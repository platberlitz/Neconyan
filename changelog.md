# Changelog

## v1.7.0

### Highlights
- With **Termeownal UI** on, the **More**, **Edit**, **Delete** and **Copy** buttons under each message stay on one line on phones instead of pushing Copy onto a second row, and the bottom chat bar with the persona picker is the same height and button size as it is without Termeownal UI.
- On an iPhone web app, switching apps while a **Roleplay** or **Conversation** reply is just starting no longer reports **Nothing was generated** while the reply keeps generating; Neconyan now checks with the server first, and a reply it cannot confirm says **Reply not confirmed** instead.
- **Companion Agents** finishing while you scroll or touch the chat no longer make the page jump down on iPhone Safari, home-screen PWA or desktop.
- Messages you send in **Conversation** now keep your active **Scenario Note** avatar instead of falling back to your base persona portrait.
- The **Import from URL** dialog now puts the URL box at the top with a clearer layout and tucks **Supported sources** (including Botbooru) into an expandable list below so long examples no longer overflow on phones.
- Button pairs, toggle strips and multi-button action bars in **Catelier** now match each other in width and height across desktop and phone screens, including the **Attach existing** and **New lorebook** bar, draft controls, option grids and confirmation actions.
- **Scratchpad** now shows token counts on your own messages, keeps them after an edit, adds a running **Session tokens** total and a live estimate while you type; the **Lorebook entries** group gains **Share every entry** to send the whole book, and pressing **Always**, **Never** or **Auto** on an entry no longer makes the Context tab jump down.
- **Settings** now sorts everything into six tabs, **Appearance**, **Layout**, **Chat**, **Privacy & alerts**, **Account & data** and **Advanced**, reopens on the last one you used, uses plainer names such as **Theme colours**, **Chat style** and **On this phone** (searching an old name still finds it), lets Miso's **Help me choose** jump straight to each setting, hides **Advanced** in **Simple Mode** and only shows the iPhone or Android streaming options on that kind of phone.
- Button pairs and multi-button rows in **Scratchpad** now match each other in width and height on phones and desktops, including the **Scratchpad** header, the **Chat**, **Context** and **Sessions** tabs, the tools above a reply, change and share cards, saved notes and the confirm buttons in Scratchpad dialogs.
- In all 17 languages, the new **Settings** tabs now appear translated, including **Layout**, **Privacy & alerts** and **Account & data**, their section headings such as **Chat style**, **Memory saving** and **Reply streaming**, the pop-up position choices and the **Settings →** directions that point you to an option.
- **Scratchpad** quick prompts now fade out before they reach a rail arrow on desktop and phone, so a prompt no longer shows partly hidden behind the arrow.
- **Catelier** proposals work with any **Prefill**: one that starts the reply with a line of prose, a reasoning block or part of the JSON, or one the model repeats with different spacing or wraps in a code fence, no longer leaves the reply reported as unfinished.
- On phones, **Catelier** no longer jumps the page down when **Cancel active request** appears or disappears while a reply is being written; the button now sits on its own row under **Review & save** and **Server requests**, and the section you are reading stays where you left it.
- **Catelier** lorebook lookups now work with any **Prefill** or surrounding prose too, including replies that carry a stray brace, a reasoning block or a tight code fence before the JSON, so matching entries are still pulled instead of being skipped as unreadable.
- A finished **Roleplay** reply no longer takes about 13 seconds to appear while your finger rests on the chat, and it now stays at the words you were reading instead of jumping several hundred pixels away.
- In the **Companion** panel, expand **What the chat model sees** to choose whether to share tracker or note history, current notes or both. **Keep this companion out of the chat prompt** pauses sharing across your chats without stopping the companion or changing those choices.
- On phones, the **Scratchpad** chat no longer jumps down while you read when the **History** link appears after saving an earlier avatar; it now shares a row with **Change** instead of adding a new one under the token count.
- A quick second tap on the swipe arrows at the bottom of a chat is no longer ignored after switching **Response controls** or after the controls under the last reply move; the chat now stays at the bottom instead of stopping just above it.
- **Quick Image Gen** now works with CivitAI straight after setup, with no separate server plugin to install; finished CivitAI images download instead of failing with a '502 UnexpectedRedirect' error, and **NanoGPT** images load from their new storage address instead of being refused as untrusted.
- In **Conversation**, the **Send** button now stays greyed out while a message is still being sent or retried after a dropped connection, instead of looking ready while a tap would be ignored.
- Fixed **Quick Image Gen** browser downloads when **NanoGPT** returns signed Cloudflare R2 image URLs without CORS headers or with query signatures.
- Fixed **Back to note** in Scratchpad: when you open it from a note, its close button now says it returns to the note instead of to the chat, on phones and in a narrow panel where only the icon shows.
- **Find it in** links in Miso's **Help me choose** guide and settings search results now scroll all the way to the setting once its section has opened, instead of stopping short above it, and the **Chat style** link now lands on the style gallery.
- Opening a Catelier draft from outside its page, such as a Scratchpad link, while Catelier is still saving or loading the **Drafts** page now waits for that to finish and then opens the draft, instead of leaving the **Drafts** page on screen.
- A **More** menu you tap on a message just after a chat loads no longer closes again by itself; the automatic keyboard focus that follows a chat load now steps back once you have already tapped, typed or scrolled.
- The **More** menu under a chat message now stays inside the chat area when it opens: its first item no longer hides under the top bar, and on a phone a menu taller than the chat scrolls inside itself instead of running under the composer.
- Added a collapsible **Featured roleplay character** card for Mecha-Kris on **Home** that installs his card, 49-entry **Mecha-Kris’ World** lorebook and 28 expression sprites only when you choose to open him; deleting him later keeps him deleted.
- **Post-Gen Agents** and **Companion Agents** now show one small **Agent changes** or **Companion agents** card with a progress bar and a chip per Agent, ticking each one off as it finishes, marking **No changes** apart from real failures and showing a distinct **Combining** step while parallel rewrites are merged, instead of a pop-up for every Agent.
- **Story Mode** now opens in a full-window **Story Studio** with an **Outline & Binder** that switches between **Outline**, **Timelines** and **Archive**, a **Context Budget** footer that can compact old chapters into summaries, **Scene Beats** you can plan and write in place, ten light and dark papers plus a **Font Size** slider under **Paper & Type**, panes you can resize and that stay how you left them on each device, a selection toolbar with a **Rewrite preview** and **Send to Workshop**, **Clarify & Brief** and **Directions** cards above the composer, **Role routing** so continuations, rewrites, beats, the **Workshop** and the **Librarian** can each use their own saved connection and temperature, an **Inspector** with **Codex**, **Workshop**, **Librarian** (continuity checks, memory and a story timeline) and **Prompts & Debug** tabs, **Character Chat** that only knows the story up to a passage you pick, **Read Aloud** and **Illustrate passage** on every passage, a **Story Wizard** that sets up a new story by asking you questions, and **Export** to Markdown, HTML, plain text or a **Story Bundle**; server-side writing that asks to keep a model's reasoning budget now keeps it as well. Switching, branching or renaming a chat keeps archived passages and **Character Chat** conversations with their story. The **Outline** redraws faster in long manuscripts. **Workshop** uses the selected connection, and **Role routing** shows missing connections and presets so you can replace or clear them.
- **Open Mecha-Kris** on **Home** now uses the same button as **Choose a character**, so it looks right in every **Shell Style**, on phones and desktops and in **Compact** Home.
- The **Agent changes** and **Companion agents** cards now fold down to a single row with the progress bar and count beside the title (**Hide Agent list**), remembered for later runs, and Roleplay replies written on the server now show the live **Agent changes** card too, through **Combining** to **Done**.
- Leaving **Story Mode** clears its panels from **Roleplay**, **Home** opens at full width, and other panels keep their keyboard shortcuts while Story is open.
- Quoted lines inside a light-coloured HTML card or note in a chat message now stay dark and readable in **Roleplay** and **Conversation**, including when **Dialogue Colors** recolours the speaker, while quotes on dark cards and in plain prose keep their colours.
- A server-side reply that finishes while you're scrolling on your phone no longer moves the words you're reading.
- Post-reply **Agents** and **Companions** run again when **Dialogue Colors** fixes or recolours earlier messages while a Roleplay reply is being written, so the reply keeps their changes and **Rerun agents** still works after a recolour.
- **Relationship Tracker** and companion portraits now show the right picture for a character whose **{{char}}** name differs from their **Display name**, including a tracker entry about another card, and **Dialogue Colors** keeps that character marked **Keep** when **Keep the card's character** is on, in 1-on-1 and group chats.
- The filter bar behind the search box and category buttons in **Agents** > **Library** no longer shows as a darker rectangle; it blends into the panel in every theme.
- In **Dialogue Colors**, **Add current card** now lists the card under its character name (the optional **{{char}}** name) when the card has one, so the row matches the name on its messages.
- In **Agents** > **Library**, the search box and filter pills now stay below the **My agents**, **Library** and **Connections & defaults** tabs when you scroll the template list on a wide screen.
- The **Chatroom** companion now separates its shared base prompt from individual **Site Prompts** in **Companion notes**, gives each built-in site (including **4chan**, **Reddit**, **Twitter / X**, **Discord / Twitch**, **AO3 / Wattpad**, **Newsroom**, **Infomercial**, **In-World** and **Mixed**) its own platform-native voice that is sent only when active, and replaces the raw **Custom Style Library** text box with per-style **Style name** and **Style prompt** controls.
- Toggling **Write for User** or other variable-setting prompts now takes effect on the very first server-side **Roleplay** reply instead of waiting until a reswipe or regenerate.
- Notebooks can now be deleted for good from **Delete notebook** beside **Rename notebook**, after one confirmation that names the notebook and its note count.
- The new **Trope Guard** Companion lets you list the tropes you are tired of, for every chat, one character card or group, or just this chat, with one-tap **Quick add** picks for common clichés; the reply model is told to keep them out from the very first message, Trope Guard checks each reply for slips and fresh alternatives, and when one slips in anyway it rewrites that reply once (you can switch this off) and says what it caught on its note.
- Cards that play more than one character now have a **Cast** section in the Classic Editor's **Basics** tab and in **Catelier**'s **Identity**, where you can **Add character** or **Set up cast** from a name like 'Kaveh & Alhaitham', give each character aliases, link their solo card with **Link solo card**, reorder them, and see **Solo card not found** or **Matched by name** when a link needs a look; each name fills {{char1}} to {{char8}}, {{cast}} and {{castCount}}, the **Relationship Tracker** shows each character's solo portrait, and **Dialogue Colors** borrows solo colours with **Refresh cast colours** to copy them again.
- **Trope Guard** now shows up in **Agents** > **My agents** on existing accounts too, installed and switched off, so you don't have to dig it out of the **Library**; delete it and it stays deleted.
- The built-in **Chatroom** sites now write fresh, scene-specific posts from a mix of poster types instead of repeating the same stock lines, and custom styles follow the same rule.
- **Scratchpad** is easier to find when you just want to ask something: Home has an **Ask in Scratchpad** row, each assistant in **Choose an assistant** has its own **Ask in Scratchpad** button, the last **First paws** step and the '/?' help guide point there too, and **General Scratchpad** now says it takes Neconyan and everyday questions, with new **How do I…** and **Everyday question** starters.
- The **Extra Character Reactors** list in the Chatroom agent editor now shows each character's small round avatar beside their name, the way Meower does, and **Edit site prompts** keeps its accent colour in every Shell Style instead of turning into a grey button with dark text.
- On phones, the **Edit site prompts** box in the Chatroom prompt editor no longer leaves a big empty gap above its button - the note now takes only the space its text needs.
- In **Agents**, the lines under **What the chat model sees** now carry a small **?** button that explains the line in a tooltip when you hover, tap or focus it, instead of notes that stayed on screen.
- Scratchpad has a **Full screen** button beside the **Sessions** tab that hides the header and gives the conversation the whole screen on phones and desktop.
- Buttons in **Notebooks** now come in even pairs that take less room: the phone formatting toolbar fits on two rows, **Graph** puts **Diagram** and **List** beside its title, and the **Property table** sorts from one **Sort by** menu.
- **Proofreader** now swaps stock flustered lines such as 'don't make it weird' for wording that fits the character, and fixes demihuman and anthro tails and other animal traits that move in ways the species or the characters' positions can't allow, such as a cat wagging its tail happily, checking the species on the character and persona cards.
- In **Scratchpad**, the **Full screen** button now fills with your accent colour while full screen is on, in every Shell Style, instead of showing a dark icon on a dark button outside Calico.
- When a model cannot accept an assistant prefill, Neconyan now leaves it out, writes the reply without it and shows a short notice, instead of failing the reply. This covers **Start Reply With**, the **Assistant Prefill** field and partial prefills.
- Replies rewritten by several **Agents** at once no longer come back with backslashes before every quote, which also broke **Dialogue Colors** and painted each speaker in the wrong colour instead of the one locked in the panel.
- Dialogue Colors' **Recolor entire chat** and **Refresh rendered dialogue** now also fix replies that were saved with a stray backslash before every quote, so the quotes and colours come back right in one click, and you can undo it from the toast.
- **Quick Image Gen**'s **Nanobanana (Gemini)** backend now lists **Nano Banana 3**, Google's newest image model, at the top of the model picker with 8K output and the extra-wide and extra-tall shapes; it needs a paid Gemini API key, so **Nano Banana Pro** stays the default.
- **Quick Image Gen** now stops Nanobanana **Reference Images** at 14, the most Google's Gemini image models take, instead of 15.
- **Quick Image Gen** no longer adds your **Negative Prompt** to **NanoGPT** requests, where models such as WAI Illustrious drew those words into the picture; the field is greyed out with a note while NanoGPT is selected and comes back for other providers.
- **Quick Image Gen** now lists the CivitAI ecosystems it supports (SD 1.5 and SDXL, including Pony and Illustrious) under **Model URN**, warns as soon as you paste a checkpoint from another ecosystem, and its error names the rejected ecosystem instead of a vague 'unsupported' message.
- Turn on **Let the AI generate images** in Quick Image Gen's **Automation** tab and Roleplay and Conversation replies can send a picture by themselves when the story calls for one, drawn with your current Quick Image Gen settings.
- **Mewmory** shows NPC details that still need a source, opens manually saved references in the **Archive** and follows promises through to their outcome. **Scratchpad** can guide you through the controls and suggest an NPC or story event for you to review and save.
- Mewmory’s “Used” badge counts a promise when its cue brings it into a reply. Pinned events still count as memories.
- **Scratchpad** now checks which reasoning levels the selected model supports on both the current connection and saved profiles, so it can skip an unsupported **None** setting and send it on models that allow it.
- In **Story Mode**, you can now press a rewrite or **Refine** while the story is saving: it waits for the save, then goes through, and **Stop** cancels it. Before, the buttons switched off and could stay off after the save had finished.
- **Scratchpad** now shows more of its messages in your language: the notices when an undo needs another preset or the lorebook is gone, two shared-character errors, **Current preset** in Context, and the announcement that a reply could not finish. Names you chose, such as a preset, character or lorebook called History, now stay exactly as you typed them in these messages and in the errors about a missing lorebook, entry or character.
- Importing a JanitorAI card through **Import from URL** or **BotSearcher** now keeps its first greeting when the card hides its definition, so the chat opens on the first intro instead of the second, and the first intro is no longer repeated at the end of the alternate greetings.
- The **Agents** > **Library** tab now scrolls as one page instead of a list inside a page, its category filters look like the **My agents** list, and **Add another** no longer looks greyed out.
- Server Roleplay replies that use **Let the AI generate images** or an Assistant or Pathfinder tool now show their words live while they are written, instead of appearing all at once when the reply is finished.
- In translated **Catelier**, characters, lorebooks and other names now stay exactly as you typed them. In every language, the cursor stays in **Revision notes** while the next step arrives, and **Writing partner** and **Guided facts** use the same names as the rest of Catelier.
- Conversation replies now send each line of a character's reply as its own message in **Conversation**, in direct messages and group messages, **Regenerate message** and **Rewrite reply with AI** included, while a code block stays in one message and a line break you type with Shift+Enter stays inside your own message.
- **Catelier** is now translated in all 17 languages, including its descriptions, error messages and the **Cast** editor. A dozen English texts are clearer too: Catelier no longer says "publish" when it means saving a character to your own library.
- Neconyan starts lighter because **Story Mode** now loads its writing tools the first time you open it or its settings page instead of on every start, and loads them at start again on a device that has used it; the first **Story Mode** chat you open on a new device shows the plain chat for a moment before the manuscript appears, and its settings show up in the settings search once they have loaded. Dragging a Companion to a new place in the **Companions** panel no longer lets go of the grip when the panel refreshes mid-drag.
- **Catelier** now has a translated name in all 17 languages, like Mewmory and Purrks. Look for **Miautelier** in German, **Gataller** in Spanish and **ニャトリエ** in Japanese.
- Trope Guard has one small **Add a trope** box per list, so adding a trope takes one line instead of editing a multi-line list, and **Quick add to** starts collapsed and stays open or closed for the session
- In **Story Mode** on phones, the **+ Beat** button now stays clear of the swipe arrows under the **Messenger** and **Tide** chat styles, and switching from **Full home** to **Recent chats only** on **Home** now starts at the top so the layout bar and **Recent chats** heading stay in view.
- In a translated Neconyan, your tags, folders, lorebooks, expressions and **Quick Image Gen** setups now keep the names you gave them. Lorebook and Quick Image Gen counts are worded more clearly.
- Aligned help buttons, framed groups and resized count fields in **What the chat model sees** on companion cards and in the **Companion** panel for phones and desktops.
- Saving a chat no longer stops with "Chat integrity check failed" just because **Mewmory** showed hidden messages again or a new server reply was saved a moment earlier. Your change and Neconyan's are both kept.
- **World Info Lab** now lets you attach any saved lorebooks directly on the Scan tab to test them without activating them on a character, persona, chat or globally, with an option to include Neconyan's active lorebooks alongside them.
- In **Lorebooks**, clicking a lower entry on desktop no longer jumps the entry list back towards the top, and the entry editor now stays in view beside the list while you scroll.
- **Expressions**, **Quick Image Gen**, character folders, tags and lorebooks now appear translated in all 17 languages, including the errors you are most likely to meet.
- In **Termeownal UI**, the main slash command is now /nnterm; saved Quick Replies and earlier habits keep working.
- Arabic pop-ups and short notifications containing English or Latin names now keep right-to-left sentence order and punctuation placement instead of reordering around the name.
- Messages containing a very long run of spaces, tabs or repeated hashes on one line no longer freeze the page while rendering.
- Fixed the **Add a character or assistant** picker in **Catelier** → **Interview** opening unstyled when **Scratchpad** had not been opened yet.
- In **Catelier**, the **Attach existing** lorebook picker now shows the real count of library lorebooks the first time it opens instead of '0 library lorebooks'.
- Switching between tool pages now clears the previous tool's introduction, tour invitation and active tour straight away instead of leaving them under the new tool's title while it loads.
- In a translated Neconyan, Lorebook health findings and version history messages now keep the entry names, keywords and commit messages you typed.
- In **Mewmory**, switching tabs right after opening the panel or moving from another tab no longer drops your tap, and the status indicator now shows **Working...** while a Mewmory action is running.
- In **Story Mode**, **Retry** in the Story bar and its note in **Role routing** now re-enable automatically once a chat save finishes, instead of staying stuck on 'Wait for the passage to finish saving before retrying.'
- A failed browser **Deep Swipe** (such as in group chats) no longer deletes an existing swipe, hides the real error, or leaves a later **Stop** redrawing the chat with a stray stopped notice.
- Notes in **Notebooks** with headings containing a very long run of spaces, tabs or repeated hashes on one line no longer freeze the page while reading, editing or indexing.
- Fixed **Lorebooks** keyword splitting so adjacent regex keys without spaces after commas and plain keywords with slashes such as 'and/or' no longer split or merge incorrectly.
- Quick Image Gen now remembers the prompt, negative prompt, style and image size you save in each configuration.
- Roleplay keeps the text and pictures of a tool reply together. Reveal its steps or the actions for each saved message when you need them.
- In a translated Neconyan, Lorebook Test keys sample previews and matched excerpts now keep the text you typed.
- In **Story Mode**, **Try Again** in the rewrite preview now shows 'Wait for the current reply to finish.' and disables while another reply or rewrite is busy even when the selection toolbar is closed, and clears automatically once the reply finishes.
- You can drag and resize Character Expressions in desktop Roleplay again with Movable panels enabled.
- OpenAI **GPT-6.1 Sol**, **GPT-6.2**, and reasoning-active **GPT-6** requests now omit unsupported sampling parameters, logprobs, and Chat Completions tool definitions and send `max_completion_tokens`, matching GPT-6 Astra and preventing HTTP 400 errors on native OpenAI and OpenAI Responses endpoints.
- In **Mewmory**, automatic updates on an idle chat now retry when their busy-service backoff expires instead of waiting ten minutes for the next full scan.
- The native xAI connection now sends the chosen Reasoning Effort to Grok 4.3, Grok 4.5, Grok 4.6, Grok 4.7 and Grok Build models instead of dropping it.
- Opening the **?** help note beside **Web search** in **Catelier** (and the other **Reference context** and writing-format notes) now keeps the full explanation inside its card and on screen on both phones and desktops instead of clipping the right side.
- In **Agents**, **Starter kits** count pills now stay on one line beside long kit names on phones.
- Notes in **Notebooks** with very long runs of backticks or thousands of blank lines no longer freeze indexing, embed previews or Read view rendering.
- Switching chats now saves your latest message edits, **Author’s Note** and chat variables, even when you switch with **/go**, **/char** or **/random**.
- In **Story Mode**, the **Codex** now clears the previous card's entries and notes when you switch cards, even with **Highlight names** off.
- Fixed quiet generations and **Story Mode** rewrites failing when a linked active lorebook was missing, switching away from the **Editor** tab while it refreshes no longer jumps back, and opening **Dialogue Colors** settings right after load no longer lands on **Regexes**.
- Going to **Home** from an open chat and using **General Scratchpad** no longer reopens that chat or drops your chosen **Home** persona when a background chat refresh or **Conversation** close event runs.
- Fixed **Accent Profiles** losing their picked colours after a reload, and the **Home** Open button's label is now readable with dark accents on both Calico tones.
- Inline links and inline code now stay readable when a very pale or dark **Accent Profile** is used on matching light or dark themes.
- Reopening a one-message chat no longer recounts the greeting in **MacroEnhanced** (**This chat**'s character message counter and **{{charmsgcount}}**) or schedules an unnecessary chat save when switching chats.
- **NanoGPT** now shows sampling controls for the selected model and provider. When the list is incomplete, you can still adjust **Temperature** and **Top P** where the model allows them, with a note that the provider may skip them.
- Reopening a chat with only a greeting no longer saves it again or triggers **React to current roleplay**. On desktop, the first **Lorebook** entry tab opens with the editor so the controls stay put.
- In a translated Neconyan, your quick replies, voices, colours and other names in the bundled extensions now stay as you typed them. Counts in **BotSearcher**, **Meower** and **Dialogue Colours** are worded more clearly. The questions before deleting or replacing a **Quick Reply** set now show the set's name exactly as written.
- I fixed **Scenario Note** avatars reloading with every message in **Roleplay** and **Conversation**.
- **Quick Reply**, **Regex**, **Text to Speech**, **BotSearcher**, **Meower**, **Dialogue Colours** and other bundled extensions now appear translated in all 17 languages. Ready-made quick replies are added in your language.
- Group chats now behave the same wherever a reply is written: a passing 'all' no longer makes every member answer, keyword **Agents** check your own message and **Companions** fire once per message instead of after every member, away members leave **Expressions** sprites and the **Guided Generations** picker, **Ensemble replies** keep their after-reply **Agents** in every passage, server replies stay in each member's own lines and fill every **Agent** macro, and new groups keep **Hide Muted Member Sprites**, per-member models and **Scene Director**.
- Fixed remaining English captions, button overflow in **Regex Agent Themes** and **Prompt Tags**, a stray 'null' in **Meower** settings, and the all-sources connection error in **BotSearcher**.
- The **Roleplay** group bar now shows who answers next and the scene on one tappable line, keeps every member on a scrollable row of faces (muted, away and **Narrator / GM** members are marked), and opens a small member card with **Speak now**, **Speaks next**, **Whisper**, **Away** and **Mute** when you tap a face, so you can queue several members in order; the **Scene** drawer gains **Whisper to** and **Who is here** chips with **All here**, a hidden bar leaves a **Show group bar** row, Manual groups offer **Pick for me** after you send, and the group editor is split into **Cast**, **Turns**, **Opening** and **Fine-tuning** tabs with drag handles, **Chattiness in this group**, clearer **Who answers** choices, **List order carries on from the last speaker**, and a **Group greeting** and **Group scenario**.
- Lorebooks can now bring in lore before its keywords come up: **Natural activation** adds a few eligible entries per reply by **Random chance** or **Let AI choose**, entries can opt out with **Exclude from natural activation**, and a card's **Excluded entries** in **Link to Lorebook** keep lore it already covers (such as separate Kaveh and Alhaitham entries on a Kaveh & Alhaitham card) out of its replies, including **Pawthfinder** retrieval.
- In group chats, **Companions** can now run **Once per turn** after the last member replies instead of after every reply (new installs start there, and each Companion can override it), Agents gain **Run for** to pick which members they run for with **Skip the Narrator**, Companion notes say who heard them and keep whispers away from members who did not, progress cards name the member, and Agent prompts get group turn macros such as **{{nextSpeaker}}** and **{{isLastSpeaker}}**.
- Searching your settings now highlights matches with a soft accent tint that stays readable in every theme and **Shell Style**, and the repair buttons in **Repair transferred data** now use the accent fill, with a visible edge on secondary buttons in **Slate Flat**.
- A reply that fails because a character card, group or chat was edited outside Neconyan now points you to **Settings** → **Account & data** → **Import & Restore** → **Repair transferred data** instead of saying the chat changed and to try again.
- When a chat, character card or group file was changed outside Neconyan, the error now has a **Review changed files** button that lists just the changed files with their names, types, reasons and sizes, lets you tick the ones to keep and backs up only those before **Back up selected and repair** accepts them, without blocking chats while it checks; damaged or missing files are listed under **Needs attention** with what to do, and the old whole-library repair stays under **Repair the whole library instead**.
- **Agents** and **Companion Agents** now treat a reply that opens with 'I can't', 'I cannot', 'I won't' or a similar refusal as a refusal and move on to your next fallback connection instead of showing it as a note or rewrite; if every connection refuses, the previous note or the original text is kept.
- Group chats get two new Companions in the Agents **Library**: **Group Scene Recap** sums up each group turn once the last member replies (who spoke, who heard a whisper and why the **Scene Director** chose them), and **Group Spotlight** notes who has gone quiet and who to bring in next; with replies written **On the server**, Scene Director, Narrator and whispered group turns now keep writing after you close the page too.
- Each group member's **Connection** in the cast details now picks a saved Chat Completion or Text Completion connection profile instead of a typed model, so that member's replies go through the profile's API, model and key while the prompt still follows the chat; **Use the chat's connection** is the default, older typed models keep working as **Typed model**, and a deleted or mismatched profile stops that member's turn with a clear error instead of quietly using the chat's connection.
- In group chats, every member who is in the scene brings their **Character's Note**, character lorebooks and their own **Character Author's Note** to each reply, not only the member speaking, while members who are away or muted are left out, and **Dialogue Colors** starts each member in their own card's colour, with **Refresh member colours** to copy them again.
- **Quick Image Gen** now accepts a custom **Nanobanana** model name for a reverse proxy, offers **Tsubaki 3.5** and **Tsubaki 3.5 Flash** on **PixAI**, edits each **PixAI LoRAs** entry in its own row, and lets you redraw, repaint, extend or apply a **Toolbox** edit to a **PixAI** image.
- In bundled frontend builds, **Storybook** chat style name decorations (`~ Name ~`) and other CSS text decorations now keep their spaces next to punctuation instead of collapsing them.
- Renaming a **Quick Reply** set whose name contains quotation marks or backslashes now updates the set dropdowns immediately instead of leaving them stale until reload.
- **Scratchpad** preset checks and read-only preset summaries now list only the Chat Completion samplers supported by the selected connection and model, instead of falling back to every sampler, and omit samplers when a model supports none.
- With **Termeownal UI** on, headings in **Manage extensions** and **Planning canvases** in **Notebooks** now use your chosen heading font and bold Vietnamese letters.
- **Text to Speech** now shows one error notice when a character's chosen voice cannot be found, instead of stacking a second technical **Unable to attain voiceId** pop-up on top of it or repeating the notice for every part of the same message.
- **Companions** now try once with a shorter reply when your provider says the requested reply would exceed its context window.
- Added **Boxes & Kitties**, a new tabletop adventure mode where you play through interactive stories led by **Beau**, **Bella**, **Mecha-Kris** or your own character card.
- When a reply in **Conversation** spans several lines, each bubble slides into view with a short pause between lines.
- In **Persona → More → Settings**, you can now reopen each chat with the persona you last sent a message as, without locking it to the chat.
- I slimmed down the buttons on **Compact Home** for desktop, added clearer arrows to **Fine-tuning** and **Switching Presets**, fixed the **New snippet** accent and brought back the reasoning picker beside your persona for **OpenAI (Responses)**.
- Choose **One prompt** for **After-reply agents** or **Companion agents** to send compatible tasks in one request and still see each agent in the progress toast.
- **Quick Image Gen** now accepts proxy URLs ending in `/v1` for **Nanobanana** without adding a second version to the URL and getting a 404.
- In **Quick Image Gen**, **Generating...** keeps your accent colour and PixAI's **Add LoRA** has a plus icon and a coloured background so it's easier to spot.
- The five drawers in **Agents** under **Connections & defaults** now have arrows that point down to open and up to close.
- I fixed the missing icons in Safari, matched the **Switching Presets** arrow to the others in **Parameters** and cut the wasted space in **Lorebook settings**.
- The **Agents** tour and Taro's **Help me choose** guide now compare **One prompt** (the most cache-friendly option), **Run together** and **Run one at a time**, and **Help me choose** lets you apply your chosen **Execution rhythm** with an **Undo** button.
- A prompt in **Presets** can now hold **Options**: named pieces such as genres or pacing that you switch on and off with chips right in the prompt list and in **Pinned prompts** beside the desktop chat, in **Any of these** or **Only one** sets, and only the ones switched on are sent.
- Message screenshots now tell you what they're doing, with a **Cancel** button for when you change your mind, and **Split long screenshots into several images** cuts a long chat between messages instead of handing you one endless strip.
- **Boxes & Kitties** now draws both figures in a two-person scene at the same head size, plays its sounds when Neconyan is installed under a hidden folder such as `~/.local/share`, keeps **Storyteller Fallbacks** right under **Models**, shows the provider's own error when a scenario **Generate** fails, never shows a new speaker with the previous character's picture while their art loads, keeps a character on stage while their next expression loads on a slow connection, no longer flashes a page-tall Beau in the Hall before the tour styles load, keeps **New game** in one place when the Hall opens, no longer jumps back to the top of a story page while you're reading it, and opens **Table Studio** fully styled every time; **Agents** progress toasts in one-to-one chats no longer add the character's name to the title.
- **Custom (OpenAI-compatible)** connections now fill their model list as soon as you finish entering the URL, without pressing **Connect** or sending your saved key to a new address, and **Reasoning Effort** and the sampler sliders follow what the endpoint says each model accepts; Agents and background work step a saved level the model does not report down to the nearest one it does and tell you once, while chat still refuses it.
- **Character Expressions** now makes sprites the Boxes & Kitties way: draw a base, then every expression from that base so your character stays the same, with livelier poses, **Extra art cues**, a queue you can pause, retry or walk away from, copying to and from the Workshop Library, and phone sprites that sit beside the text at the size you like.
- **Story Mode** is now **Meownuscript**. It opens on its own start page instead of taking over the roleplay chat you had open, and a chat you've turned into a story stays one until you say otherwise. Miso's waiting there too, and **Show me around** gets you a quick tour out of him. The header and buttons are calmer, with the rarer tools tucked under one **More** menu, and they're easier to hit on a phone. The page is mostly prose now, with one text box and one row of buttons under it - **Show chat tools** in **More** brings the usual chat buttons back. On a computer, **Outline** and **Inspector** start open beside the page, and you can close either one. Prompting Lab's **Token ledger** is now the **Token log**, and what you'd saved under the old names comes with you.
- In a translated Neconyan, the names you gave things in **Macro Enhanced**, **Prompting Lab**, **World Info Lab** and **Time Machine** now stay as you typed them.
- Opening one of Neconyan's own settings backups in **Time Machine** works again; it could fail with "That backup could not be read."
- **Meower**, **Prompt Tags** and **Meownuscript** now show the names of timelines, profiles and presets exactly as they are when they ask before removing or resetting them.
- **Macro Enhanced** now shows the names of variables and macros exactly as they are when it asks before removing them.
- **Macro Enhanced**, **Prompting Lab**, **World Info Lab** and **Time Machine** now appear translated in all 17 languages. Macro Enhanced's long guides and slash commands are still in English.
- Paste a Wyvern character link into **BotSearcher** or **Import from URL** and the card comes in with its lorebook. Links from a creator's profile work too, and **Import from URL** keeps the portrait.
- You can now enter an API key for a **Decision preset** when **Let AI choose** picks your lore, right under the preset in **Natural activation**. The TypeSafe preset works there now too.
- On a computer, **Connections** now uses the full width: your saved connections sit along the top, with the provider on the left and its models on the right. **Presets** is easier to read too, with plainer section names and Import, Export, Rename and Delete tucked under **More**. **New** starts a fresh Chat Completion preset without touching your connection, and Miso can set it up from three quick questions.
- **Agents** now try once with a smaller output limit when your provider says the request would exceed its context window, as **Companions** already did, and both recognise that error from more providers.

### Merged Staging PRs
- PR #1110 (2026-12-04) `fix(replies): do not report a running reply as nothing generated`
- PR #1111 (2026-12-04) `fix(terminal-ui): fit message actions and the phone chat bar`
- PR #1112 (2026-12-04) `docs(readme): refresh Agents and Catelier screenshots for 1.6.2`
- PR #1113 (2026-12-04) `fix(scroll): stop companion finish viewport jumps during touch scroll`
- PR #1114 (2026-12-04) `chore: remove dead and deprecated code`
- PR #1115 (2026-12-05) `chore: remove remaining dead code, unused CSS, and lifecycle wrappers`
- PR #1116 (2026-12-05) `feat(import): redesign import from URL dialog`
- PR #1117 (2026-12-05) `chore(release): bump staging version to 1.7.0`
- PR #1118 (2026-12-05) `fix(catelier): make button pairs and grids symmetrical`
- PR #1119 (2026-12-05) `feat(scratchpad): show token counts and share every lorebook entry`
- PR #1120 (2026-12-05) `feat(settings): sort settings into six plain-English tabs`
- PR #1121 (2026-12-05) `fix(scratchpad): make button pairs match in size`
- PR #1122 (2026-12-07) `feat(story-mode): turn Story Mode into a full-window Story Studio`
- PR #1123 (2026-12-05) `fix(scratchpad): keep quick prompts clear of the rail arrows`
- PR #1124 (2026-12-05) `fix(i18n): translate the new Settings tabs and sections in 17 locales`
- PR #1125 (2026-12-06) `test(e2e): fix nightly Settings sweep and rail order failures`
- PR #1128 (2026-12-06) `fix(catelier): keep prefills from breaking proposal JSON`
- PR #1130 (2026-12-06) `feat(agents): let users keep a companion out of the chat prompt`
- PR #1131 (2026-12-06) `fix(catelier): stop the phone header pushing the reader down`
- PR #1132 (2026-12-06) `fix(catelier): use parseCreatorJson for lorebook lookups`
- PR #1133 (2026-12-06) `fix(scroll): keep finished roleplay replies in place under a still finger`
- PR #1134 (2026-12-06) `fix(scratchpad): stop History pushing the phone chat down`
- PR #1135 (2026-12-06) `fix(conversation): keep Send busy while a lost submission is resent`
- PR #1136 (2026-12-06) `fix(swipe): keep the chat at the bottom when response controls move`
- PR #1137 (2026-12-06) `fix(quick-image-gen): bundle relay, handle redirects and trust R2 hosts`
- PR #1138 (2026-12-06) `test(scratchpad): match the phone header and accessibility checks to the app`
- PR #1139 (2026-12-06) `fix(quick-image-gen): relay NanoGPT R2 downloads and encode proxy URLs`
- PR #1140 (2026-12-06) `fix(scratchpad): name the close button after where it returns`
- PR #1141 (2026-12-06) `fix(settings): wait for drawers to open before scrolling to a setting`
- PR #1142 (2026-12-06) `fix(creator): wait for a running save before opening a draft`
- PR #1143 (2026-12-06) `fix(chat): do not close menus with the chat-open composer focus`
- PR #1144 (2026-12-06) `fix(chat): keep the More menu inside the chat area`
- PR #1145 (2026-12-07) `feat(agents): show one progress toast for Post-Gen and Companion runs`
- PR #1146 (2026-12-07) `test(conversation): make settings-get route holds one-shot`
- PR #1147 (2026-12-07) `feat(home): add Mecha-Kris as a featured roleplay character`
- PR #1148 (2026-12-07) `fix(home): give Open Mecha-Kris the Choose a character button`
- PR #1149 (2026-12-07) `feat(agents): fold progress card and show server Post-Gen progress`
- PR #1150 (2026-12-07) `fix(roleplay): keep post-reply Agents through Dialogue Colors saves`
- PR #1151 (2026-12-07) `fix(story): release studio controls when navigating away`
- PR #1152 (2026-12-07) `fix(scroll): keep the chat still when a server reply lands mid-scroll`
- PR #1153 (2026-12-07) `feat: match {{char}} name in tracker portraits and Dialogue Colors`
- PR #1154 (2026-12-07) `fix(agents): blend the library filter bar into the panel`
- PR #1155 (2026-12-07) `fix(chat): keep quotes readable on light html cards`
- PR #1156 (2026-12-07) `fix(dialogue-colors): add current card under its {{char}} name`
- PR #1157 (2026-12-07) `fix(agents): keep the library filter bar below the sticky tabs`
- PR #1158 (2026-12-08) `feat(characters): add cast to character cards`
- PR #1159 (2026-12-08) `feat(macros): add char1 to char8, cast and castCount`
- PR #1160 (2026-12-08) `feat(portraits): resolve cast members to linked solo cards`
- PR #1161 (2026-12-08) `feat(dialogue-colors): recognise cast members and seed colours from solo cards`
- PR #1162 (2026-12-08) `feat(agents): split Chatroom site prompts and overhaul platform voices`
- PR #1163 (2026-12-08) `docs(design): require symmetrical button pairs across layouts`
- PR #1164 (2026-12-08) `feat(character-editor): add Cast editor in Classic Editor and Catelier`
- PR #1165 (2026-12-08) `fix(roleplay): evaluate setvar prompts first on server replies`
- PR #1166 (2026-12-08) `feat(notebooks): allow deleting notebooks`
- PR #1167 (2026-12-08) `feat(agents): add Trope Guard anti-trope companion`
- PR #1168 (2026-12-08) `docs(changelog): record direct staging commits`
- PR #1169 (2026-12-08) `feat(scratchpad): help beginners find Scratchpad for questions`
- PR #1170 (2026-12-08) `fix(chatroom): show reactor avatars and keep site button accent`
- PR #1171 (2026-12-08) `fix(notebooks): make button pairs symmetrical`
- PR #1172 (2026-12-08) `fix(agents): remove empty gap above Edit site prompts on phones`
- PR #1173 (2026-12-08) `feat(scratchpad): add a full screen button beside the Sessions tab`
- PR #1174 (2026-12-08) `feat(agents): add tooltip explanations for what the chat model sees`
- PR #1175 (2026-12-08) `feat(agents): catch stock flustered lines and impossible animal traits`
- PR #1176 (2026-12-08) `test(notebooks): cover the 320px phone layout`
- PR #1177 (2026-12-08) `fix(scratchpad): fill the pressed full screen button with the accent`
- PR #1181 (2026-12-08) `feat(chat): skip assistant prefills the model cannot accept`
- PR #1182 (2026-12-09) `fix(agents): keep quotes unescaped when combining parallel Agent edits`
- PR #1183 (2026-12-09) `feat(quick-image-gen): add Nano Banana 3 to the Nanobanana backend`
- PR #1184 (2026-12-09) `fix(quick-image-gen): stop sending the negative prompt to NanoGPT`
- PR #1185 (2026-12-09) `fix(qig): name the rejected CivitAI ecosystem and list supported ones`
- PR #1186 (2026-12-09) `fix(dialogue-colors): repair escaped quotes when recolouring a chat`
- PR #1187 (2026-12-09) `feat(quick-image-gen): let the AI generate images with a function tool`
- PR #1188 (2026-12-09) `fix(quick-image-gen): cap Nanobanana reference images at 14`
- PR #1189 (2026-12-10) `fix(mewmory): keep cited NPC details and close fulfilled promises`
- PR #1190 (2026-12-21) `feat(boxes-and-kitties): add Boxes & Kitties tabletop adventure mode`
- PR #1191 (2026-12-10) `test(story): fix the Story Mode checks failing in the nightly`
- PR #1192 (2026-12-10) `fix(scratchpad): check reasoning effort against the selected model`
- PR #1193 (2026-12-10) `fix(mewmory): count cued promises on reply badges`
- PR #1194 (2026-12-10) `fix(story-mode): let a rewrite wait for the story to save`
- PR #1195 (2026-12-10) `fix(scratchpad): translate six captions and keep names as typed`
- PR #1196 (2026-12-10) `fix(botsearcher): keep the first greeting of hidden JanitorAI cards`
- PR #1197 (2026-12-10) `fix(agents): make the Library tab scroll and look like My agents`
- PR #1198 (2026-12-10) `test(markdown): time hostile inputs by processor use`
- PR #1199 (2026-12-10) `fix(roleplay): stream server replies that offer tools`
- PR #1200 (2026-12-11) `fix(nightly): clear the remaining browser check failures`
- PR #1201 (2026-12-10) `fix(catelier): keep names as typed in translated interfaces`
- PR #1202 (2026-12-10) `feat(conversation): send reply line breaks as separate messages`
- PR #1203 (2026-12-11) `fix(catelier): translate Catelier in 17 languages`
- PR #1204 (2026-12-11) `fix(catelier): give Catelier a translated name in 17 languages`
- PR #1205 (2026-12-11) `test(e2e): skip scoped settings reads in settings/get mocks`
- PR #1206 (2026-12-11) `feat(agents): collapse Trope Guard quick add and simplify trope input`
- PR #1207 (2026-12-11) `fix(ui): clear + beat swipe arrows, reset Home scroll and isolate E2E`
- PR #1208 (2026-12-11) `test(browser): settle four flaky nightly browser checks`
- PR #1209 (2026-12-11) `fix(i18n): keep names as typed and prepare image errors for translation`
- PR #1210 (2026-12-12) `fix(agents): align and tidy What the chat model sees controls`
- PR #1211 (2026-12-12) `fix(chats): keep both changes when the server saved the chat first`
- PR #1212 (2026-12-12) `fix(lorebooks): keep scroll position when opening lower entries on desktop`
- PR #1213 (2026-12-12) `feat(world-info-lab): attach saved lorebooks directly on the Scan tab`
- PR #1214 (2026-12-12) `fix(i18n): translate expressions, image generation, folders, tags and lorebooks`
- PR #1215 (2026-12-12) `test(i18n): allow independent exact (missing) key in scoped pipeline check`
- PR #1218 (2026-12-12) `fix(i18n): remove stray Vietnamese key from base and English dictionaries`
- PR #1220 (2026-12-12) `test(e2e): cover server-routed group image refusal through Send`
- PR #1221 (2026-12-12) `fix(i18n): keep right-to-left bidi order in Arabic pop-ups and toasts`
- PR #1222 (2026-12-12) `fix(terminal-ui): renamed terminal slash command to /nnterm with silent alias`
- PR #1223 (2026-12-12) `fix(mewmory): let the open page bring back messages held for review`
- PR #1224 (2026-12-12) `fix(markdown): stop long runs of spaces, tabs or hashes freezing Showdown headings`
- PR #1225 (2026-12-13) `fix(catelier): show real library count when Attach existing opens`
- PR #1226 (2026-12-13) `fix(catelier): load Scratchpad styles before opening the Interview assistant picker`
- PR #1227 (2026-12-13) `fix(tools): clear stale tool page intro and tour immediately when switching tools`
- PR #1228 (2026-12-13) `fix(i18n): keep user-typed names verbatim in Lorebook health findings and version history`
- PR #1229 (2026-12-13) `fix(story-mode): re-enable Story bar Retry and clear Role routing note once chat save finishes`
- PR #1230 (2026-12-13) `fix(mewmory): keep tabs responsive during refreshes and show Working status during panel actions`
- PR #1231 (2026-12-13) `fix(qig): save the current prompt and size with each configuration`
- PR #1232 (2026-12-13) `fix(expressions): keep desktop drag and resize handles in reach`
- PR #1233 (2026-12-13) `feat(chat): keep tool replies together in roleplay`
- PR #1234 (2026-12-13) `fix(mewmory): reset review hold backoff when switching chats`
- PR #1235 (2026-12-13) `fix(scratchpad): split comma-string proposed lorebook keys with regex awareness`
- PR #1236 (2026-12-13) `fix(world-info): preserve adjacent regexes and plain slashes when splitting lorebook keywords`
- PR #1237 (2026-12-13) `fix(notebooks): replace super-linear heading and fence regexes with linear-time parsers`
- PR #1238 (2026-12-13) `fix(deep-swipe): preserve swipes, surface real error, and detach Stop listener on failure`
- PR #1239 (2026-12-13) `fix(conversation): route stale group openers to the active group holder instead of a solo DM`
- PR #1240 (2026-12-13) `fix(i18n): keep user sample text and match highlights verbatim in Lorebook Test keys`
- PR #1241 (2026-12-13) `fix(story-mode): disable rewrite preview Try Again and show wait notice while busy`
- PR #1242 (2026-12-13) `refactor(generation): remove unreachable Horde guards from Generate and swipe`
- PR #1243 (2026-12-13) `fix(mewmory): retry busy idle chats at retryAt instead of waiting ten minutes`
- PR #1244 (2026-12-13) `fix(xai): keep reasoning_effort for grok-4.3+, grok-build, and grok-5+ native models`
- PR #1245 (2026-12-13) `fix(openai): apply GPT-6 sampler and tool constraints to gpt-6.1-sol and gpt-6.2 models`
- PR #1246 (2026-12-13) `fix(notebooks): avoid freezes on long backtick runs and blank lines`
- PR #1247 (2026-12-13) `fix(scratchpad): enforce proposal field caps in review edits`
- PR #1248 (2026-12-13) `fix(catelier): keep Web Search help bubble inside card and viewport`
- PR #1249 (2026-12-13) `fix(agents): keep starter kit count pills on one line on phones`
- PR #1250 (2026-12-13) `fix(chat): save pending edits before switching chats`
- PR #1251 (2026-12-13) `fix(story-mode): refresh the Codex when switching cards`
- PR #1252 (2026-12-14) `fix: resolve nightly browser check failures and races`
- PR #1253 (2026-12-14) `fix(home): keep Home open on same-chat refresh and conversation close`
- PR #1254 (2026-12-15) `fix(theme): preserve picked accents and fix #782 browser checks`
- PR #1255 (2026-12-15) `fix(macros): keep MacroEnhanced from recounting reopened greetings`
- PR #1256 (2026-12-15) `fix(theme): keep inline links and code readable with extreme accents`
- PR #1257 (2026-12-16) `fix(roleplay): confirm settings proof after saving chat`
- PR #1258 (2026-12-16) `fix(nanogpt): match sampling controls to the selected providers`
- PR #1259 (2026-12-16) `fix(home): conceal Home when Meower or Story Mode opens`
- PR #1260 (2026-12-16) `fix(markdown): skip unused showdown scans and calibrate redos guard`
- PR #1261 (2026-12-17) `fix: leave saved greetings alone and stop the Lorebook editor jumping`
- PR #1262 (2026-12-17) `fix(i18n): keep names as typed in the bundled extensions`
- PR #1263 (2026-12-17) `fix(scenario-note): cache avatars between messages`
- PR #1264 (2026-12-17) `fix(i18n): translate the bundled extensions in 17 languages`
- PR #1265 (2026-12-17) `fix(groups): fix nine group chat bugs across the page and the server`
- PR #1266 (2026-12-17) `fix(i18n): fix remaining English captions, layout overflows, and small extension faults`
- PR #1267 (2026-12-18) `feat(groups): rebuild the group bar and tab the group editor`
- PR #1268 (2026-12-18) `feat(lorebooks): introduce lore naturally and exclude entries by card`
- PR #1269 (2026-12-18) `feat(agents): make Agents and Companions group-chat aware`
- PR #1271 (2026-12-18) `fix(settings): readable search highlight and primary repair buttons`
- PR #1272 (2026-12-18) `fix(roleplay): send edited protected files to repair instead of retry`
- PR #1273 (2026-12-19) `feat(roleplay): repair only the transferred files I choose`
- PR #1274 (2026-12-19) `fix(agents): treat replies that open with I can't as refusals`
- PR #1275 (2026-12-19) `feat(agents): add group turn companions and keep Director turns on the server`
- PR #1276 (2026-12-19) `feat(group-chats): bring every present member's notes, lorebooks and colours`
- PR #1277 (2026-12-19) `feat(groups): pick a saved connection profile for each group member`
- PR #1278 (2026-12-20) `feat(quick-image-gen): add PixAI editing and model controls`
- PR #1279 (2026-12-20) `fix(scratchpad): filter Chat Completion samplers using supported Set`
- PR #1280 (2026-12-20) `fix(quick-reply): avoid selector errors when renaming sets with quotes`
- PR #1281 (2026-12-20) `fix(tts): show one error notice when a character's voice is missing`
- PR #1282 (2026-12-20) `fix(build): preserve spaces inside CSS quoted strings when minifying`
- PR #1283 (2026-12-20) `fix(css): use --sb-font-display on Extensions and Notes canvas headings`
- PR #1284 (2026-12-21) `fix(agents): retry companion requests with a smaller output limit`
- PR #1285 (2026-12-21) `fix(ui): slim desktop Home buttons and restore drawer and chat controls`
- PR #1286 (2026-12-21) `feat(conversation): stagger incoming reply bubbles`
- PR #1287 (2026-12-21) `feat(agents): add one prompt for Companions and after-reply agents`
- PR #1288 (2026-12-21) `feat(personas): reopen chats with the persona from your last message`
- PR #1289 (2026-12-21) `fix(qig): replace the proxy v1 suffix for Nanobanana requests`
- PR #1290 (2026-12-21) `fix(qig): use accent colours for Generating and PixAI Add LoRA`
- PR #1291 (2026-12-21) `fix(ui): match preset arrows and trim Lorebook settings`
- PR #1292 (2026-12-21) `fix(agents): show arrows on settings drawers`
- PR #1293 (2026-12-21) `feat(agents): explain execution rhythm in tour and Help me choose`
- PR #1294 (2026-12-22) `fix: resolve nightly browser check failures and flakes`
- PR #1295 (2026-12-22) `feat(custom): follow what each Custom endpoint model accepts`
- PR #1296 (2026-12-22) `feat(chat): show screenshot progress and split long captures`
- PR #1297 (2026-12-22) `feat(presets): add switchable options inside a prompt`
- PR #1298 (2026-12-22) `feat(story): rename Story Mode to Meownuscript and give it a start page`
- PR #1299 (2026-12-22) `feat(expressions): make sprites the Boxes & Kitties Workshop way`
- PR #1300 (2026-12-22) `fix(i18n): keep names as typed in the labs, macros and Time Machine`
- PR #1301 (2026-12-22) `fix(time-machine): open settings backups that include Quick Reply`
- PR #1302 (2026-12-22) `fix(macros): show variable names as plain text`
- PR #1303 (2026-12-22) `fix(extensions): show profile and timeline names as plain text`
- PR #1304 (2026-12-22) `fix(i18n): translate macros, labs and Time Machine in all 17 languages`
- PR #1305 (2026-12-22) `ci(tests): gate Boxes & Kitties balance simulations to balance-affecting PRs`
- PR #1306 (2026-12-22) `feat(botsearcher): import Wyvern cards from a pasted link`
- PR #1307 (2026-12-22) `fix(lorebooks): add an API key field for decision presets`
- PR #1308 (2026-12-22) `fix(agents): fit every agent output limit to the context window`
- PR #1309 (2026-12-22) `feat(model-pages): declutter Connections and Presets`

### Local Commits
- `83e3c71 ci: schedule nightly staging browser checks at 13:00 UTC`
- `9319c0a docs(design): require accented button checks across all shell styles`
- `dee5be5 feat(agents): seed Trope Guard by default for existing accounts`
- `f1f6a56 feat(chatroom): vary site voices instead of echoing stock phrases`

## v1.6.2

### Highlights
- **Agents**, **Mewmory** and **Story Mode** can now translate whole captions and counts while keeping your character names, notes and preset names as you wrote them.
- If you use **Português (Brasil)**, dates in **Change history** now use Brazilian Portuguese formatting and your saved language choice still works.
- The **Agents** page has a cleaner layout with a dedicated **Library** tab, calmer cards, a unified **Companion** setup, a lighter starter set on new accounts, and a tidier **Edit Agent** sheet.
- Switching between **Companions** and **Active agents** in the Companions panel no longer makes the other tab vanish.
- When a reply runs on the server, the **View agent changes** icon now shows up the moment your post-reply Agents finish, instead of a few seconds later once Companions, translation and the save are done, and you can open it to read the changes straight away.
- The **Pura's Randomisers Only** starter kit now says its agents come from Director Preset v16, not v12.
- Group member names stay as you wrote them, and group slash command help uses your selected language when translations are available.
- In all 17 languages, more of **Agents**, **Conversation Games**, group roleplay and **Purrks** now appears translated, and puzzle hints tell you which cell to try next.
- The **Agents** update dialog and other on-screen counts now use the right singular or plural form, so you read 'Update 1 agent' or 'Update 2 agents' in your language instead of 'agent(s)'.
- The **Vitals** card keeps its pulse icon beside **Health** when the interface language translates Heart, so it no longer shows a question mark.
- **Mewmory** now confirms when a memory has been shared and explains how to bring it into another chat, **Recall** says which passages were already in the model's input, and **Story Mode**'s copy buttons name the thoughts they copy.
- On iPhone and Safari, the chat, **Conversation**, the **Companion** panel and **Scratchpad** now stay where you are reading while replies stream, **Companion** notes finish, swipe controls appear or earlier messages change, and no longer pull you back to the bottom after you scroll up.
- Renaming a Purrk in **Catelier** no longer throws away what you type next when you click straight from **Label** into another field, such as **Prompt directive**.
- **Scratchpad** **Review** now stays open with your edits when a lorebook keyword is too long, checks only the keywords you added or changed, and no longer splits regex keywords that contain commas.
- **Scratchpad** keeps your names and picked messages as you wrote them when you use another interface language.
- **Pawthfinder** on a saved connection now sizes its lorebook search from that connection's own preset or your account context size, so it no longer stops with 'The Pathfinder request exceeds its saved connection context limit.' on longer chats and lorebooks, or borrows the context size of whichever connection is active.
- **Dialogue Colors** now asks the AI to mark sound effects such as BOOM and shows them bold, tinted with your accent and with a short pop, through a **[Dialogue Colors] Sound Effects** regex rule you can delete or switch off for good, and the **Sound effects** switch in its Appearance settings turns the whole thing off or back on.
- **Slash Commands** and autocomplete now show the exact spelling to type for commands, arguments and macros in every interface language.
- Sending a message or getting a reply no longer reloads the avatars, **Ripple** portraits, expression sprites and sleeping cats already on screen in **Roleplay** and **Conversation**, so they stop blinking with every new message. Replies written on the server get their character's expression again instead of going blank, and **Plot Compass** objectives you switch on or off straight after **Save and run** no longer snap back.
- **Install for all users** works again for extensions from a Git address, instead of failing with 'Could not install the extension. Try again in a moment.', and a failed install now tells you why, such as a wrong address or branch, or a repository with no manifest.json.
- Character cards now support a separate **Display name** for your library and an optional **Character name ({{char}})** for chats, prompts, greetings, groups, **Conversation**, **Agents**, **Catelier** and **Chub** or **JanitorAI** imports.
- A chat save interrupted while the Android or iPhone app is in the background now waits until you return instead of failing, and closing and reopening a chat after a save error loads it again instead of staying blank.
- **Catelier** now saves, reopens and writes with very large lorebooks, so **Interview** and server writing no longer stop with 'This writing request is too large' or Safari's 'The string did not match the expected pattern'; library cards keep their own **Creator** name, the depth prompt reads **Depth prompt / Character's Note**, and phone buttons and text boxes are easier to tap.
- When **Catelier** finds a local recovery copy or a previous local version it can't open, a notice now says so, and **Download it first** saves that copy to your device exactly as it was kept before you press **Discard damaged local recovery** or **Clear previous local recovery**; the notice goes away once you do.
- In all 17 languages, **Scratchpad** now appears translated, including its change cards, **Review**, the **Context** tab, quick prompts, counts and error messages.
- Tapping one chat and then quickly another now opens the one you tapped last, instead of sometimes leaving an empty chat or an error when the first one was still opening or could not be loaded.
- When **Catelier** starts writing a field suggestion, an **Interview** reply or another live answer, the page no longer jumps on iPhone or when you're near the top of the page; the button you tapped stays where it was while **Live model output** fills in at the top of the section, and a finished **Interview** reply no longer flicks the page to the top and back.
- **Purrks** fields in **Catelier** and the character editor now keep your text as you type, like their other fields, so nothing is lost if the page closes or reloads before you leave the field.
- When both of **Catelier**'s local recovery copies are damaged, one notice covers both and its two download buttons say **Download current copy** and **Download previous copy**, so it's clear which file each one saves.
- **Live model output** in **Catelier** no longer shows an empty **Model reasoning** box when the model sends no reasoning; the box appears once reasoning text arrives, and the button you tapped stays where it was when it does.
- **Catelier** now keeps the last few keys you type when you close or reload the page or switch apps on your phone: they're saved to your account straight away, and if a very large draft can't finish saving in time, **Recover** offers them the next time you open Catelier without a false 'This draft changed elsewhere' message.
- The **Add to Favorites** star in the character editor now matches the rounded shape of the toolbar buttons beside it.
- Sliding a finger along the **bottom chat bar** or the buttons beside the message box no longer switches your latest reply to another swipe; only a swipe across the messages does that.
- Stopping the server with Ctrl+C, closing its terminal or a normal shutdown, even while it is still starting, now releases its claim on the data folder, and on Linux the next start also takes over a claim left behind by a crash or power cut when the disk reports a different device number, so Neconyan no longer stops with 'The data folder is already owned or needs its ownership checked'.
- Opening a lorebook on a phone no longer shifts the entry list down a moment later when the **Health** and token meter buttons appear in the toolbar, so tapping **Edit** straight away opens the entry you tapped.
- **Catelier** can now read lorebooks as read-only **Reference context** while it writes or edits a card (pick them from a searchable list in **Dossier**, **Lorebooks** and **Writing partner**, or include the lorebooks switched on globally), checks very large lorebooks on demand for the entries a request needs, and can **Web search** with the provider you already set up for **Scratchpad**, showing its **Sources** under the reply; **Attach existing** in **Lorebooks** is now a searchable list.
- The **Rename**, **Author's Note**, **Image** and **Export** buttons on the persona page are now the same size and line up in even rows, and the **Description** tab label no longer gets cut off in Hypr Glow.
- Fixed **Roleplay** replies, **Agents**, **Quick Image Gen**, captions and character sprite lists failing with a misleading 'could not read its saved reply records' message on accounts whose settings file grew past 8 MiB; settings up to 64 MiB now load, and a larger file says so plainly.

### Merged Staging PRs
- PR #1053 (2026-11-29) `fix(i18n): localise dynamic interface captions`
- PR #1054 (2026-11-29) `fix(locale): use pt-br for Brazilian Portuguese`
- PR #1055 (2026-11-29) `docs(readme): refresh agents and scratchpad screenshots`
- PR #1056 (2026-11-29) `test: fix 1.6.1 follow-up flakes, lint and boundary count`
- PR #1057 (2026-11-29) `fix(regex): preserve card identifiers when translating labels`
- PR #1058 (2026-11-29) `fix(localisation): clarify memory sharing and other chat captions`
- PR #1059 (2026-11-29) `feat(agents): redesign workspace, cards, Library, Companions and editor`
- PR #1060 (2026-11-29) `fix(companions): keep both panel tabs when switching`
- PR #1061 (2026-11-29) `perf(agents): show Agent changes as soon as Agents finish`
- PR #1062 (2026-11-29) `test(e2e): fix Debugger imports and Agents Library browser checks`
- PR #1063 (2026-11-29) `fix(localisation): fill missing captions across all 17 locales`
- PR #1064 (2026-11-29) `fix(l10n): localise interface captions and count story words`
- PR #1065 (2026-11-29) `fix(agents): localise companion controls and retrieval counts`
- PR #1066 (2026-11-29) `fix(agents): credit the randomiser kit to Director Preset v16`
- PR #1067 (2026-11-30) `fix(l10n): use the right word forms for interface counts`
- PR #1068 (2026-11-30) `fix(l10n): preserve group names and translate command help`
- PR #1069 (2026-11-30) `fix(l10n): translate agents, games and group captions in 17 locales`
- PR #1070 (2026-11-30) `fix(scroll): steady viewports on WebKit during generation and Agents`
- PR #1071 (2026-11-30) `fix(creator): keep Purrk fields on rename and fix nightly 782 checks`
- PR #1072 (2026-12-01) `fix(scratchpad): keep untouched keywords and check edited ones in Review`
- PR #1073 (2026-12-01) `feat(dialogue-colors): add sound effects with a deletable regex rule`
- PR #1074 (2026-12-01) `fix(scratchpad): keep slash keywords separate when editing Review keys`
- PR #1075 (2026-12-01) `fix(pathfinder): size saved connections from the saved context`
- PR #1076 (2026-12-01) `fix(chat): stop reloading unchanged avatars and portraits per message`
- PR #1077 (2026-12-01) `fix(scratchpad): keep names as typed in translated captions`
- PR #1078 (2026-12-01) `fix(i18n): keep slash command syntax as typed`
- PR #1079 (2026-12-02) `fix(extensions): install for all users into the right folder`
- PR #1080 (2026-12-02) `fix(chat): unblock reopened chats and hold saves while backgrounded`
- PR #1081 (2026-12-02) `feat(characters): separate display name and character name`
- PR #1082 (2026-12-02) `test(chat): pin that a failed group open leaves a newer open alone`
- PR #1083 (2026-12-02) `fix(catelier): keep huge lorebooks working and fix audit bugs`
- PR #1084 (2026-12-02) `fix(chat): keep the last tapped chat when an older open fails`
- PR #1085 (2026-12-02) `feat(catelier): save a damaged local recovery copy before discarding it`
- PR #1086 (2026-12-02) `docs(agents): correct the catelier text input note`
- PR #1087 (2026-12-02) `fix(i18n): translate Scratchpad interface across all 17 non-English locales`
- PR #1088 (2026-12-02) `feat(catelier): save a damaged previous recovery copy before clearing it`
- PR #1089 (2026-12-02) `fix(catelier): keep the page still when live output opens`
- PR #1090 (2026-12-02) `fix(catelier): save purrks fields as you type`
- PR #1091 (2026-12-02) `feat(catelier): explain a damaged previous local recovery copy`
- PR #1092 (2026-12-02) `fix(catelier): name the copy each damaged recovery download saves`
- PR #1093 (2026-12-03) `fix(catelier): hide the model reasoning box until it has text`
- PR #1094 (2026-12-03) `fix(characters): save purrks fields as you type`
- PR #1096 (2026-12-03) `fix(catelier): save typed text when the page closes`
- PR #1097 (2026-12-03) `fix(character-editor): match the favourite button to the toolbar`
- PR #1098 (2026-12-03) `fix(chat): stop swipes below the messages from changing the reply`
- PR #1099 (2026-12-03) `fix(data): release the lease on exit and reclaim it after a reboot`
- PR #1100 (2026-12-03) `fix(lorebooks): stop phone toolbar jump and fix nightly browser checks`
- PR #1101 (2026-12-03) `chore(ci): upgrade playwright to 1.65.1`
- PR #1102 (2026-12-03) `feat(catelier): add reference lorebooks, lookup and web search`
- PR #1103 (2026-12-03) `test(e2e): record the Catelier lore context test's browser time`
- PR #1104 (2026-12-03) `fix(quick-image-gen): stop registering an unload listener`
- PR #1105 (2026-12-03) `fix(personas): even up action buttons and unclip the Description tab`
- PR #1106 (2026-12-04) `chore(release): prepare 1.6.2`
- PR #1107 (2026-12-04) `test(e2e): fix Chromium 159 and test isolation failures`
- PR #1108 (2026-12-04) `fix(settings): read settings up to 64 MiB and name oversized files`

## v1.6.1

### Highlights
- Pura's randomisers, including **Chaos Mode**, **Genre Randomiser** and **Combined Director's Cut**, now come already installed in **Agents**, switched off, so you can turn one on without adding it from the library first.
- Scratchpad's **Dictate** and **Talk mode** buttons are now off until you turn them on with **Show Dictate beside Send** and **Show Talk mode beside Send** under **Context → Setup → Dictation and voice**.
- A chat save cut off by a brief server restart or dropped connection now keeps retrying and unlocks the chat once the server confirms it, instead of refusing every later save, reply and **Mewmory** update until you reload. A save a crash left half-done no longer locks the whole account until the server restarts.
- **Chat could not be saved** now shows once instead of once per attempt and says what actually went wrong, as do the settings, theme and preset save notices, and **Group Chat** saves that lose the connection now say so.
- Deleting messages while the chat can't be saved now puts them back with a **Message not deleted** notice, instead of taking them off the screen while the saved chat still has them.
- A connection problem between Neconyan and your AI provider now says so instead of showing a bare 'Connection error.'
- Replies and **Agents** keep going while the Android or iPhone app is in the background, and the Android app no longer reloads your workspace after one missed check of its local server.
- Quiet replies stay open behind a reverse proxy, and Android diagnostics now include a short, redacted record of page warnings and errors.
- Several **Agents** and **Companions** running at once over a plain local address, as in the Android app, Termux or on your home network, now finish instead of being cut off partway, and a dropped connection or a timed-out request is reported as such rather than looking like you pressed **Stop**.
- With **After-reply agents** set to **Run together**, at most four **Agents** or **Companions** send their requests at once, and on a server reply the additions from Agents that finished are kept when another one running beside them fails.
- A burst of the same error now shows one notice instead of a pile, at most four error and warning notices show at a time and the rest wait their turn, and every one is also written to the browser console so there's something to go on when reporting a problem.
- Several Agents failing in one pass share a single toast that names them, a provider error from a background Agent or Companion request no longer shows a second toast, and saying no to **Connecting To Proxy** shows its message once for every request that was waiting.
- After a reply with **Agents** finishes, a reply that already showed its error no longer comes back a few seconds later as 'A reply that ran in the background failed'.
- **Mewmory** shows a lasting automatic-hiding problem once instead of after every reply, **Text to Speech** reports a voice service it can't reach once per message and stops reading the rest of it, and **Quick Image Gen** and **Notebooks** stop repeating the same connection error.
- Automatic chat naming tries again after the next reply when the model can't be reached, instead of showing an error.
- **Vector Storage** and **Character Expressions** wait for a running reply, Roleplay job or Agents before saving the chat.
- A server reply finishing no longer runs **Quick Replies** set to run on chat change, stops speech or cancels image generation as if you'd switched chats.
- Reopening the **Companion Panel** after a server reply finishes its **Agents** now takes you back to the card you were reading instead of dropping you near the bottom, and opening it in a different chat starts at the top.
- Dragging in **Edit sidebar** is steadier: an interrupted drag, such as by a system gesture, an alert or switching apps, puts the button back where it was, holding a grip on a phone no longer selects text or opens the long-press menu, and with reduced motion on a phone the button lands where you let go.
- Host checking now switches on once for setups carried over from older versions, where it was off by default; if you switch it off again afterwards, it stays off.
- Pasting a full address such as `https://neconyan.example.com/` into `hostWhitelist.hosts` in `config.yaml` now works: Neconyan reads it as the host name and says so at startup, and entries it can't use now get a startup warning instead of failing silently.
- The **Forbidden** pages now have the Neconyan look, with a pixel cat holding up a stop sign, name the address they turned away and show the exact lines to add to `config.yaml`. Long addresses wrap on phones instead of running off the screen.
- The **Connection not secure** and **Not found** pages now wear the same dark card and backflipping cat as **Session expired**, and **Not found** has a link back to Neconyan.
- With reduced motion turned on, the cats on **Session expired**, the loading screen and the **In-Chat Agents Glossary** now stay still, and Safari and iPhone no longer download the 347 KB moving pixel cat when **Home** opens.
- Character names keep symbols like & and < exactly as you typed them, even after you edit the card or start a chat from **Pals**.
- Restoring a complete account from a ZIP or folder now brings back your **Mewmory** stories and their recovery records.
- Clear the proxy in a **Chat Completion** profile and both replies and helper requests connect directly, even if you previously used a proxy for that provider.
- **Chat Completion** and helper requests use their own **Word Bias** preset, even if you change it while another request is starting.
- Edits made in **Prompts** now stay with the intended preset.
- **Mewmory**'s **Embeddings** settings now show the matched tokenizer as soon as the automatic choice saves, and **Mewmory** holds on to less memory after reading very large chats or archives.
- Saved **Scratchpad** discussions remain readable if notebook proposal data is damaged.
- Opening **Games** no longer brings back an empty **Conversation** DM after you delete it.
- In **Conversation**, **Remember group DMs in this solo DM** now includes group memories for every active member who enables it.
- Opening a group chat no longer silently stops when the app refreshes its group list at the same moment, and if the group was deleted meanwhile you now get a message saying so instead of nothing happening.
- The **Missing lorebook links** notice waits for a character that's still loading, so it no longer leaves out the reminder to import the card's embedded lorebook.
- Long folder names wrap above the note list in **Notebooks**.
- Agents, Companion and Mewmory screens in 17 languages now use each language's settled terms throughout, so help text names every button as it appears, and their untranslated text is now translated.
- The character-finding labels on **Home** and in **Simple Mode**, such as **Import a character**, are now translated, and labels without a translation yet stay in plain English instead of appearing half-translated.
- In other languages, the **Purrks** bulk-delete checkboxes now read fully translated, and a group chat in **Recent** whose member has no name no longer shows 'Character · Conversation Mode' in English.
- The **Replace With** hint in the **Regex** editor now mentions named capture groups in every language and keeps `{{match}}` untranslated, and the Russian warning about an invalid reasoning return type now names the type you gave it.

### Merged Staging PRs
- PR #1009 (2026-11-27) `feat(config): switch host checking on once for older configs`
- PR #1010 (2026-11-27) `feat(pages): give the Forbidden pages the Neconyan look`
- PR #1011 (2026-11-27) `fix(import): restore mewmory with complete account backups`
- PR #1012 (2026-11-27) `fix(characters): preserve character names on read and save`
- PR #1013 (2026-11-27) `fix(profiles): honour a cleared proxy for profile requests`
- PR #1014 (2026-11-27) `fix(server): bound unfinished lines in the log buffer`
- PR #1015 (2026-11-27) `fix(mewmory): refresh the tokenizer hint after saving`
- PR #1016 (2026-11-27) `fix(generation): use the word bias selected for each request`
- PR #1017 (2026-11-27) `feat(pages): give the HTTPS and 404 pages the dark card`
- PR #1018 (2026-11-27) `fix(games): keep deleted solo DMs closed`
- PR #1019 (2026-11-27) `fix(conversation): remember group DMs for their active members`
- PR #1020 (2026-11-27) `fix(notebooks): wrap long folder headings`
- PR #1021 (2026-11-27) `feat(security): accept pasted addresses in hostWhitelist.hosts`
- PR #1022 (2026-11-27) `fix(lorebooks): wait for a loading card before naming missing links`
- PR #1023 (2026-11-27) `fix(pages): keep the session and sign-in cats still under reduced motion`
- PR #1024 (2026-11-28) `fix(docs): keep the docs reader cat still under reduced motion`
- PR #1025 (2026-11-28) `fix(companions): keep the panel's place when a server reply finishes`
- PR #1026 (2026-11-28) `fix(generation): stop the watchdog aborting healthy replies`
- PR #1027 (2026-11-28) `fix(home): stop Safari fetching the moving cat under reduced motion`
- PR #1028 (2026-11-28) `fix(i18n): finish the Agents and Companion translations in 17 languages`
- PR #1029 (2026-11-28) `fix(chat): recover unconfirmed saves instead of locking the chat`
- PR #1030 (2026-11-28) `fix(agents): cap parallel Agents at four and share one failure toast`
- PR #1031 (2026-11-28) `fix(toasts): merge repeated alert toasts and log every one`
- PR #1032 (2026-11-28) `fix(apps): keep replies alive on phones and behind proxies`
- PR #1033 (2026-11-28) `fix(i18n): exclude non-visible keys from locale builder and refresh English catalogue`
- PR #1034 (2026-11-28) `fix(l10n): keep untranslated prose out of single-word fallback patterns`
- PR #1035 (2026-11-28) `test(e2e): pass reducedMotion through contextOptions`
- PR #1036 (2026-11-28) `fix: stop repeat notices and chat-change churn after replies finish`
- PR #1037 (2026-11-28) `fix(i18n): translate Home and Simple Mode character-finding strings`
- PR #1038 (2026-11-28) `fix(mewmory): keep oversized reads out of the cache`
- PR #1039 (2026-11-28) `fix(prompts): keep prompt edits in their own preset`
- PR #1040 (2026-11-28) `fix(scratchpad): keep saved discussions readable after proposal damage`
- PR #1041 (2026-11-28) `fix(rail): put a dragged row back when the browser cancels the press`
- PR #1042 (2026-11-28) `feat(scratchpad): make the voice buttons opt in`
- PR #1043 (2026-11-28) `feat(agents): seed Pura's randomisers by default`
- PR #1044 (2026-11-28) `fix(chat): keep deletions that cannot be saved and say why saves fail`
- PR #1045 (2026-11-28) `test(undo): skip first-run setup in the message Undo fixture`
- PR #1046 (2026-11-28) `fix(rail): stop long-press menus cancelling edit sidebar grip drags`
- PR #1047 (2026-11-28) `test(ios): retry page taps the simulator cancels`
- PR #1048 (2026-11-28) `fix(l10n): finish translations nightly browser checks caught`
- PR #1049 (2026-11-28) `fix(groups): finish group opens interrupted by a group list reload`
- PR #1050 (2026-11-28) `test(locales): fail translations that drop or add placeholders`
- PR #1051 (2026-11-29) `chore(release): prepare 1.6.1`

## v1.6.0

### Highlights
- Press **What's new** on Home to see what changed in this version. A small dot tells you when there's something you haven't read yet.
- You can now see and change who heard each message in a group chat. **Who heard this** on a message shows who heard it and lets you change that, **Everyone hears this** reaches members who are away or join later, and **Remember from message** in the **Scene** panel sets where the group's memory starts.
- Each group member's **Memory** can be **What they heard**, **Only with the group** or **Everything**, and **Catch up on what was said** fills a member in on the lines they missed.
- New scene commands and macros run the scene from the message box, such as `/heard-forget`, `/away`, `/scene-location` and `{{groupPresent}}`.
- Group chats from SillyTavern's Presence extension keep who heard what, and its slash commands still work.
- **Mewmory** follows the scene in group chats: each speaker recalls and writes only what they heard, and a member who catches up gets back the memories they missed. Lorebook entries made from a group chat, and memories you share to another chat, only include what every member heard. When the server writes a group reply instead of your browser, each speaker still recalls only what they heard.
- In a **Conversation** group DM, **Edit members** adds and removes pals in the same group and keeps its history.
- **Scratchpad** can check cards, presets and lorebooks for problems, explain why a lorebook entry didn't fire and fix its activation settings. `/check` and `/why` take you straight there.
- Turn on **App diagnostics** in **Scratchpad** and it reads Neconyan's own recent errors and crash reports when you ask what went wrong, with keys and chat text left out.
- Turn on **Neconyan source code** in **Scratchpad** and it reads the code behind a bug before it answers, cites the files and lines, and can draft a bug report for you to copy. It's off by default and only ever reads.
- When **Scratchpad** needs something you haven't shared, like your preset, the last prompt sent or your Companions' notes, it asks with a **Share with the assistant** card. Untick anything you'd rather keep back and press **Share & continue**; nothing turns on until you do.
- **Scratchpad** changes can be tried and undone. **Try first** rehearses the next reply with the change in place, marked **Rehearsal · Unsaved change**, and **Undo** on the card or in **Sessions → Change history** puts back what it replaced. Undo stops rather than overwrite anything you've edited since.
- **Scratchpad** can rewrite, add and delete messages in a **Conversation** chat, and edit your preset there too once you tick **Current preset**.
- General **Scratchpad** can share up to eight lorebooks at once. Pick each one from **Add a lorebook** under **Share a lorebook**, and the assistant can suggest edits to any of them.
- Ask one **Scratchpad** assistant the same thing on two connections with **Compare with a second connection**, read both replies side by side, then press **Keep only this reply** on the one you prefer.
- **Talk mode** beside **Dictate** turns **Scratchpad** into a spoken conversation: your turn goes when you pause, the reply is read aloud and it listens again.
- Type your next **Scratchpad** message while a reply is still coming and press **Queue follow-up**; it goes as soon as the reply finishes.
- Each writing companion in the **Companion panel** has its own stop button, so you can stop one without stopping the rest.
- You can edit a **Memory Shard** note by hand, section by section, or switch to **Raw Markdown**.
- **Memory Shard** follows your **Regex Agent Themes**, with a live preview and per-tracker overrides.
- **Plot Compass** shows numbered directions on its newest note. Tap one and the next reply goes that way; leave them and it follows the one marked **Suggested**. Its card follows your **Regex Agent Themes** too.
- **Dice Roller** has **Auto roll** and **Auto send** under **Roll options**. Pick a choice from **CYOA Choices with Skill Checks** or **Doors with Fate Checks** in the **Companion panel**, or type its number, and it gets its own d100 roll for the reply.
- Characters can go in folders, shown as their own page or as tabs above the list, and **Sort with AI** can fill them for you. Folders stay off until you turn them on.
- **Author's Note** has a **Full screen** editor for long notes.
- Text boxes that take macros warn you about unknown or unclosed ones, without stopping you saving.
- When a chat's linked lorebook no longer exists, Neconyan tells you when you open the chat and offers **Review links** or **Remove links**.
- Lorebook **Health** lists damaged entries that the editor can't open.
- Custom connections can **Hide unsupported reasoning levels**, so **Reasoning Effort** shows only the levels your model really has.
- The **Server** panel has **Server Memory (Node.js)**, where you can set how much memory the server may use if it keeps running out of memory, for example on a small computer or in Termux on a phone.
- Neconyan speaks Turkish. Choose **Türkçe (Turkish)** under **Language** in **User Settings**; the cats make their puns in Turkish too. Thanks to YusufErenGoc for the translation.
- A new **Reload Neconyan** button in the sidebar saves your chat and settings, then reloads the app. While a reply is still arriving or a message edit is open, it shows a notice instead, and it asks first if something would be lost.
- The **Companion panel** docks beside the chat on a computer instead of covering it. Drag its inner edge, or use the Left and Right arrow keys on the divider, to resize it.
- **Scene Director** waits up to 30 seconds by default, and you can change that per group with **Director timeout (seconds)** under **Group Controls**.
- **Scratchpad**'s **Context** tab opens with **What Scratchpad will read** and splits its choices into **Sharing**, **Replies** and **Setup**.
- **Scratchpad**'s quick prompts sit in one scrolling row that folds into a slim bar once the session gets going.
- **Level Up Companion** and **User-based Stats Generator** pick up your **Regex Agent Themes**.
- Slash command suggestions match your accent, and a button in the message box shows a command's details without losing what you've typed.
- `/help slash` has a search box and splits commands into core and extension ones.
- The built-in model list has the newer OpenAI, Gemini 4, Kimi, GLM and Mistral models.
- With **Send with Enter** on **Automatic (PC)**, Enter adds a new line on iPads, in the iPhone app and on other touch screens, as it already did on phones.
- On a turn where nothing changed, **Level Up Companion** and **User-based Stats Generator** answer with one short line instead of a whole new sheet, so quiet turns cost much less and your last stat sheet stays on screen.
- Termeownal UI has its own **Hide cats (Kittyless)** switch, and it keeps the cat ears where they fit its layout instead of putting them everywhere.
- The lorebook editor scrolls with the whole page instead of inside its own box.
- The sleeping cat picker has moved to **Settings → Appearance → Interface**.
- When Neconyan reloads itself for an update, a **Neconyan updated** notice tells you so, once.
- **Quick Image Gen** fills in the selected configuration's name when you save, so saving over it takes one press.
- BotSearcher shows a **JanitorAI needs a security check first** notice with a login window, as it already did for JannyAI.
- Translations are more complete and read more naturally: whole sentences for counts, your own names and text left as written, and translated **Agents** starter kits and templates.
- Search boxes across the app find Turkish words with İ and ı, and so does the search in **Manage chat files**, which looks through chat names and messages on the server.
- Turkish and Vietnamese headings no longer mix thin letters into bold words.
- Home opens before the rest of startup has finished.
- A streaming reply adds its new words to the message on screen instead of building the whole message again each time.
- A big chat saves only the messages that changed, instead of sending the whole chat each time.
- The Android and iPhone apps start, update and come back from the background more reliably.
- **Lorebook Override** in **Conversation** loads the book you pick into replies, and **Character default (no override)** loads the card's own linked lorebooks. Before, neither put a single entry in the prompt.
- Deleting a DM or group DM sticks now, even after a reload or in another tab.
- A **Conversation** change that couldn't be saved because your settings were saved at the same moment is no longer lost quietly. Neconyan saves it again by itself and tells you if it still can't.
- Renaming a character keeps their memory, mute, **Use as Narrator / GM** role and per-member model in every group they're in.
- Deleting or renaming a lorebook updates every link to it, including other cards, unopened chats, personas, Notebooks and **Lorebook Override** in **Conversation**.
- A lorebook whose file keeps its entries as a list opens with every entry, instead of showing none.
- Outfit, vitals and map blocks from trackers no longer get copied into story replies as raw text.
- Text inside comment macros such as `{{comment}}...{{/comment}}` really is kept from the model now.
- **Stop** keeps the words that had already arrived.
- A failed **Regenerate** keeps the reply you had.
- Roleplay replies written on the server no longer stop when a saved lorebook link points at a deleted or damaged book; they use the rest.
- A server that runs out of memory says so in its crash report and starts again.
- **Stay open in the background** tells you when the browser or another app stopped its sound while you were away, instead of still saying it's keeping Neconyan open.
- Neconyan no longer reloads itself for an update that isn't there when the server reports its version slightly differently after a restart.
- The **Companion panel** opens without freezing, even with lots of themed companions or on iPhone.
- The **Companion panel** reopens on the card you were reading.
- Hiding the **Dice Roller** with the eye button in the **Companion panel** folds it down to its title like the other hidden companions, and it no longer rolls when the panel opens until you show it again.
- When a **Scratchpad** session file is damaged, Scratchpad says it couldn't be read and leaves the file alone, instead of looking empty.
- A **Scratchpad** reply finishes after a dropped connection instead of sticking on 'Working'.
- **Mewmory** no longer refuses replies in chats with long hidden thinking data or inlined pictures.
- **Recall** searches stay separate from the memories **Mewmory** picks for your next reply.
- With **Keep new messages off the record** on in **Mewmory**, a reply continued on the server stays off the record too.
- **Scratchpad** no longer uses memories from a chat that has **Mewmory** switched off.
- A damaged **Mewmory** archive no longer stops later saves after you rename or delete a chat or character.
- An API key you type in for a **Mewmory** model stays tied to the address you saved it with, so changing the address no longer sends it to another service.
- **Name chats automatically** works with thinking models such as Gemini 4 Neon, and tells you when it couldn't name a chat.
- The top-bar search brings up the keyboard on Android instead of closing again.
- Adding a prompt in **Prompt Manager** right after saving another no longer closes and empties its editor.
- Private asides a group member sends you in **Conversation** only draw on lines that member heard, and members marked away don't send them.
- In groups that join cards together, members marked away are left out of the others' prompts.
- Companions with **Include Author's Note** get the whole active Author's Note, including character and persona notes.
- With **Random gradients for new NPCs** on in **Dialogue Colors**, a new character's gradient shows as soon as the reply lands.
- The **Relationship Tracker** card header no longer squashes names into a narrow column on phones.
- Long **Memory Shard** records wrap instead of pushing the **Companion panel** sideways on phones.
- **Deep Swipe** arrows no longer vanish when you swipe right after opening a chat.
- Long group names wrap in the group editor.
- The group editor's **Chat Lore**, **Ext. Media** and **Delete** buttons have labels.
- The group editor shows the group's name at the top on phones.
- **Scratchpad** edits to a Scenario Note no longer fail when the model gets the note's ID slightly wrong.
- The persona picker stays open, where you left it, while you tick Scenario Notes.
- The **UI Theme** gallery's **All**, **Dark** and **Light** buttons stay put, and each list starts at its first card.
- **Catelier**'s macro preview no longer fails on a slow machine before it has even started.
- The Android app keeps the setting that lets other devices on your network reach it across restarts, instead of switching back to this device only.
- On phones, Cozy Warm's message box is as wide as the other styles', so its placeholder isn't cut off.
- Long notebook and folder names wrap inside their pills on a computer.
- The left cat ear on cards matches the right one on Home, the Server cards and the Characters header.
- **Notes** opens in the Docker image, whichever user the container runs as.
- Tightened security across local connections, imports, card rendering, extensions, Docker and the mobile apps.
- A new install refuses requests sent to an address it doesn't recognise, so a web page can't use a made-up address to reach a Neconyan server on your own device. localhost and IP addresses still work, and so does any domain name you list under `hostWhitelist.hosts` in config.yaml.
- An install upgraded from 1.5.7 or earlier, including Docker, Android and iPhone installs, keeps this check switched off, because its saved config already has `hostWhitelist.enabled: false`. To switch it on, list any domain name you open Neconyan through under `hostWhitelist.hosts`, then set `hostWhitelist.enabled` to `true` and restart.
- Android rescue backups made without your API keys really leave them out.

### Merged Staging PRs
- PR #776 (2026-11-20) `fix(settings): keep theme filters in view when pressed`
- PR #778 (2026-11-20) `fix(deps): upgrade simple-git to patch security advisories`
- PR #779 (2026-11-20) `fix(ci): let the pr manager write pull request labels`
- PR #781 (2026-11-20) `fix(persona): keep the bottom bar picker from jumping`
- PR #783 (2026-11-20) `fix(replies): preserve replies through stops and failures`
- PR #784 (2026-11-20) `fix: stabilise nightly browser checks`
- PR #785 (2026-11-20) `fix(mewmory): protect archive, recall and model settings`
- PR #786 (2026-11-20) `fix(scratchpad): preserve sessions and recover interrupted replies`
- PR #787 (2026-11-21) `fix(mobile): improve app startup, updates and device usability`
- PR #788 (2026-11-21) `fix(scratchpad): use short references for scenario note edits`
- PR #789 (2026-11-21) `fix(mobile): restore the compact composer layout`
- PR #790 (2026-11-21) `fix(conversation): make deleting a DM or group DM stick`
- PR #791 (2026-11-21) `feat(conversation): edit group DM members in place`
- PR #792 (2026-11-21) `fix(android): honour supported server config edits on restart`
- PR #793 (2026-11-21) `fix(agents): strip echoed line-format companion trackers`
- PR #794 (2026-11-21) `perf(rendering): stop redundant page-wide and per-token work`
- PR #795 (2026-11-21) `perf(chat): stop the send path waiting on counts and layout`
- PR #796 (2026-11-21) `perf(settings): coalesce rapid style previews`
- PR #797 (2026-11-21) `perf(chat): key editing styles off message classes`
- PR #798 (2026-11-21) `perf(chat): stop rebuilding chat lists on every event`
- PR #799 (2026-11-21) `perf(world-info): stop rebuilding scan text and key patterns`
- PR #800 (2026-11-21) `perf(dialogue-colors): reuse normalised settings and trim rules`
- PR #801 (2026-11-21) `perf(expressions): refresh on events instead of an idle poll`
- PR #802 (2026-11-21) `perf(prompting-lab): read the inventory in one request`
- PR #803 (2026-11-21) `perf(mewmory): refresh quietly in the background`
- PR #804 (2026-11-21) `perf(conversation): paint streamed previews in place`
- PR #805 (2026-11-21) `perf(chat): cut observer work on every streamed write`
- PR #806 (2026-11-21) `perf(settings): skip unchanged saves before serialising`
- PR #807 (2026-11-21) `perf(streaming): patch streamed text instead of replacing it`
- PR #808 (2026-11-21) `perf(shell): skip unchanged message action scans`
- PR #809 (2026-11-21) `perf(mewmory): skip prompt history while memory is off`
- PR #810 (2026-11-21) `perf(server): trace only API requests`
- PR #811 (2026-11-21) `perf(server): skip compression inside the phone apps`
- PR #812 (2026-11-21) `perf(server): reuse the rewritten home page`
- PR #813 (2026-11-21) `perf(server): keep the settings parse after a save`
- PR #814 (2026-11-21) `perf(thumbnails): stop enlarging small portraits`
- PR #815 (2026-11-21) `perf(jobs): select from the shared job ledger`
- PR #816 (2026-11-21) `perf(chat): count saved chat rows once`
- PR #817 (2026-11-21) `test(thumbnails): give the large portrait check time`
- PR #818 (2026-11-21) `perf(server): leave the agent library out of startup`
- PR #819 (2026-11-21) `perf(sw): skip rewriting unchanged cache entries`
- PR #820 (2026-11-21) `perf(thumbnails): request phone-sized images in lists`
- PR #821 (2026-11-21) `perf(ios): keep a node compile cache between launches`
- PR #822 (2026-11-21) `perf(start): bound the update fetch`
- PR #823 (2026-11-21) `perf(extensions): wait only for named dependencies`
- PR #824 (2026-11-21) `perf(home): open Home before other startup listeners`
- PR #825 (2026-11-21) `perf(streaming): stop repeated netstat checks`
- PR #826 (2026-11-21) `perf(i18n): load only the English strings that differ`
- PR #827 (2026-11-21) `perf(agents): build the agent list when shown`
- PR #828 (2026-11-21) `perf(chats): stat recent chats in short batches`
- PR #829 (2026-11-21) `perf(sw): serve labelled styles and libraries from cache`
- PR #830 (2026-11-21) `fix(groups): close scene visibility gaps`
- PR #831 (2026-11-21) `perf(startup): fetch characters while extensions load`
- PR #832 (2026-11-21) `perf(time-machine): capture presets while idle`
- PR #833 (2026-11-21) `perf(startup): fetch groups while extensions load`
- PR #834 (2026-11-21) `test(thumbnails): retry a reset request in the cached check`
- PR #835 (2026-11-21) `perf(startup): fetch avatars while extensions load`
- PR #836 (2026-11-21) `perf(chat): hide the chat without restyling every row`
- PR #837 (2026-11-21) `perf(startup): cache modules under one import map`
- PR #838 (2026-11-21) `feat(plot-compass): let me pick the next direction from the note`
- PR #839 (2026-11-21) `perf(startup): cache stylesheets under their own labels`
- PR #840 (2026-11-21) `perf(agents): skip the bundled library when unchanged`
- PR #841 (2026-11-21) `perf(startup): stamp assets without a production build`
- PR #842 (2026-11-21) `test(e2e): stop waiting on transitions in a hidden chat`
- PR #843 (2026-11-21) `feat(groups): add scene memory rules`
- PR #844 (2026-11-21) `perf(mobile): skip swipe rail measuring during start-up`
- PR #845 (2026-11-21) `perf(chat): ask a media query for phone width in the bubble boundary`
- PR #846 (2026-11-21) `perf(models): skip scroll work while the model list is hidden`
- PR #847 (2026-11-21) `feat(groups): show and edit who heard a message`
- PR #848 (2026-11-21) `feat(groups): add scene commands, macros and SillyTavern import`
- PR #849 (2026-11-21) `fix(settings): move the cat picker under interface`
- PR #850 (2026-11-21) `feat(server): apply scene rules to server group replies`
- PR #851 (2026-11-22) `fix(browser): repair the nightly staging checks`
- PR #852 (2026-11-22) `feat(server): send scene lines and open server replies for scene chats`
- PR #853 (2026-11-22) `feat(mewmory): recall per group speaker`
- PR #854 (2026-11-22) `feat(mewmory): write group memories per audience`
- PR #855 (2026-11-22) `feat(mewmory): keep group secrets out of hiding, sharing and lorebooks`
- PR #856 (2026-11-22) `fix(groups): leave away members' cards out of joined-cards prompts`
- PR #857 (2026-11-22) `fix(server): recall Mewmory per speaker on server group replies`
- PR #858 (2026-11-22) `fix(agents): give Agent Mewmory macros the speaker's memories`
- PR #859 (2026-11-22) `feat(server): write whispers and reply-to hearing on the server`
- PR #860 (2026-11-22) `feat(characters): add folder tabs and auto-sort`
- PR #861 (2026-11-22) `feat(mewmory): give interviews and overviews an audience`
- PR #862 (2026-11-22) `feat(mewmory): reopen memories after a catch-up`
- PR #863 (2026-11-22) `feat(groups): add 'Everyone hears this' lines`
- PR #864 (2026-11-22) `fix(roleplay): skip unavailable lorebooks in server replies`
- PR #865 (2026-11-22) `feat(groups): add a memory starting point per chat`
- PR #866 (2026-11-22) `feat(groups): add 'Only with the group' memory mode`
- PR #867 (2026-11-22) `fix(conversation): let Roleplay group asides follow the scene`
- PR #868 (2026-11-22) `perf(mewmory): release unused archive data during extraction`
- PR #869 (2026-11-22) `chore(release): start staging at 1.6.0`
- PR #870 (2026-11-22) `fix(lorebook): show full pages and surface damaged entries`
- PR #871 (2026-11-22) `feat(mewmory): read inline float32 embeddings`
- PR #872 (2026-11-22) `fix(lorebooks): load saved entry lists and align entry tools`
- PR #873 (2026-11-22) `perf(mewmory): store embeddings as compact float32 values`
- PR #874 (2026-11-22) `feat(scratchpad): check cards, presets and lorebooks for problems`
- PR #875 (2026-11-22) `perf(characters): limit cards processed at once on a cold list`
- PR #876 (2026-11-22) `fix(plot-compass): honour selected directions`
- PR #877 (2026-11-22) `feat(scratchpad): edit lorebook activation settings and trace misses`
- PR #878 (2026-11-22) `fix(macros): hide text inside scoped comments`
- PR #879 (2026-11-22) `feat(scratchpad): add App diagnostics so assistants see Neconyan's own errors`
- PR #880 (2026-11-22) `feat(scratchpad): add /check and /why shortcuts for diagnoses`
- PR #881 (2026-11-23) `feat(lorebooks): warn when a linked lorebook no longer exists`
- PR #882 (2026-11-22) `test(mobile-layout): declare requestAnimationFrame for lint`
- PR #883 (2026-11-23) `fix(browser): clear the latest nightly staging failures`
- PR #884 (2026-11-23) `test(android): report a missing JDK before checking headers`
- PR #885 (2026-11-23) `fix(i18n): localise author’s note examples`
- PR #886 (2026-11-23) `fix(i18n): collect multiline attribute captions correctly`
- PR #887 (2026-11-23) `test: fix remaining tests-folder lint errors`
- PR #888 (2026-11-23) `refactor(i18n): remove the retired select2 name selector`
- PR #889 (2026-11-23) `fix(lorebooks): preserve names in the additional lorebooks picker`
- PR #890 (2026-11-23) `fix(connections): preserve user-named folder headings`
- PR #891 (2026-11-23) `fix(purrks): preserve chosen names in bulk-delete captions`
- PR #892 (2026-11-23) `fix(i18n): keep the tracked characters list label translated`
- PR #893 (2026-11-23) `fix(server): explain out-of-memory stops and start again after a crash`
- PR #894 (2026-11-23) `fix(browser): record why a page reloaded and keep the keep-alive honest`
- PR #895 (2026-11-23) `fix(i18n): remove obsolete checkpoint tooltip entries`
- PR #896 (2026-11-23) `fix(i18n): match the English checkpoint tooltip to its translation key`
- PR #897 (2026-11-23) `perf(chats): hold fewer copies of a chat while saving and loading`
- PR #898 (2026-11-23) `fix(i18n): correct the Icelandic solo DM delete label`
- PR #899 (2026-11-23) `fix(i18n): preserve names in the primary lorebook picker`
- PR #900 (2026-11-23) `fix(i18n): make the structured prefill slot hint translatable`
- PR #901 (2026-11-23) `test(chat): verify the intended Tide message reaches the lower edge`
- PR #902 (2026-11-23) `perf(mewmory): stop redoing whole-archive work on every status check`
- PR #903 (2026-11-23) `feat(scratchpad): record failed text completion requests in app evidence`
- PR #904 (2026-11-23) `fix(creator): start the macro preview time limit when the worker is ready`
- PR #905 (2026-11-23) `fix(server): count logged strings towards the log buffer cut limit`
- PR #906 (2026-11-23) `feat(shell): tell people once when the page reloaded itself for an update`
- PR #907 (2026-11-23) `fix(crash-diagnostics): record the stopped server build`
- PR #908 (2026-11-23) `feat(reasoning): let custom endpoints hide unsupported reasoning levels`
- PR #909 (2026-11-23) `feat(conversation): load the Lorebook Override book into replies`
- PR #910 (2026-11-23) `perf(server): cut memory pressure and chat-save buffers`
- PR #911 (2026-11-23) `fix(generation): let background jobs pass the character regex check`
- PR #912 (2026-11-23) `fix(folders): fix Sort with AI settings sync and large libraries`
- PR #913 (2026-11-23) `fix(companions): include composed Author's Notes for Companions`
- PR #914 (2026-11-23) `fix(reasoning): recognise prefixed custom models`
- PR #915 (2026-11-23) `fix(folders): make Sort with AI work with thinking models and stale settings`
- PR #916 (2026-11-23) `fix(lorebooks): clear every link when a lorebook is deleted or renamed`
- PR #917 (2026-11-23) `perf(chats): patch large chat saves instead of sending whole chat`
- PR #918 (2026-11-23) `fix(conversation): load the card's linked lorebooks on character default`
- PR #919 (2026-11-23) `fix(folders): unblock AI sorting after background jobs end`
- PR #920 (2026-11-23) `feat(groups): refresh group chats and configure director timeout`
- PR #921 (2026-11-23) `feat(slash-commands): restyle autocomplete and command help`
- PR #922 (2026-11-23) `perf(chats): avoid repeated reads and checksums during saves`
- PR #923 (2026-11-23) `fix(lorebooks): clean persona and Notebook links on delete and rename`
- PR #924 (2026-11-23) `fix(character-folders): stop Sort with AI replaying a lost request`
- PR #925 (2026-11-24) `fix(companions): wrap long Memory Shard lines in the panel`
- PR #926 (2026-11-24) `fix(topbar): stop slow taps closing the search they just opened`
- PR #927 (2026-11-24) `feat(characters): make folders and folder tabs opt-in`
- PR #928 (2026-11-24) `feat(macros): warn under text fields about unknown or broken macros`
- PR #929 (2026-11-24) `fix: clear the nightly browser check failures`
- PR #930 (2026-11-24) `feat(companions): add Stop to each writing companion`
- PR #931 (2026-11-24) `fix(groups): wrap group editor title and label action buttons`
- PR #932 (2026-11-24) `feat(companions): make Memory Shard human-editable with HTML display`
- PR #933 (2026-11-24) `feat(server): add a Node.js heap cap setting to the Server panel`
- PR #934 (2026-11-24) `feat(authors-note): add full screen note editor button`
- PR #935 (2026-11-24) `feat(i18n): add the Turkish interface catalogue`
- PR #936 (2026-11-24) `feat(plot-compass): add styled HTML card and Regex Agent Themes support`
- PR #937 (2026-11-24) `feat(scratchpad): share the last prompt sent when asked`
- PR #938 (2026-11-24) `feat(botsearcher): show the security check notice for JanitorAI`
- PR #939 (2026-11-24) `fix(in-chat-agents): restore Plot Compass tracker scripts on saved agents`
- PR #940 (2026-11-24) `fix(dialogue-colors): paint new NPC gradients when the reply lands`
- PR #941 (2026-11-24) `fix(in-chat-agents): restore Plot Compass card scripts on every account`
- PR #942 (2026-11-24) `feat(quick-image-gen): prefill save with the selected configuration name`
- PR #943 (2026-11-24) `fix(regex-themes): style User-based Stats and Level Up companions`
- PR #944 (2026-11-24) `feat(scratchpad): check neconyan source code when diagnosing bugs`
- PR #945 (2026-11-24) `feat(home): add What's new with a staging preview`
- PR #946 (2026-11-24) `fix(agents): keep the relationship card header horizontal on narrow cards`
- PR #947 (2026-11-24) `fix(home): keep What's new scrollable on iPhones`
- PR #948 (2026-11-24) `feat(regex-themes): style Memory Shard companion`
- PR #949 (2026-11-24) `feat(scratchpad): let the assistant ask to share more context`
- PR #950 (2026-11-24) `fix(companions): stop the panel freezing on open and on button presses`
- PR #951 (2026-11-24) `feat(scratchpad): rehearse a suggested change before saving it`
- PR #952 (2026-11-24) `docs(changelog): add Turkish to the v1.6.0 highlights`
- PR #953 (2026-11-24) `feat(scratchpad): undo saved changes and keep a change history`
- PR #954 (2026-11-24) `fix(mewmory): stop counting hidden reply data as prompt text`
- PR #955 (2026-11-25) `feat(companions): dock the panel beside the chat`
- PR #956 (2026-11-24) `fix(i18n): stop thin letters in Turkish and Vietnamese headings`
- PR #957 (2026-11-25) `chore(ui): remove dead onboarding modal markup and language selector binding`
- PR #958 (2026-11-25) `ci(miso): hold merge-ready verdict when fork workflows await approval or fail without jobs`
- PR #959 (2026-11-25) `fix(companions): stop the panel freezing when opened in busy chats`
- PR #960 (2026-11-25) `feat(scratchpad): read Companion notes in Roleplay`
- PR #961 (2026-11-25) `fix(i18n): protect Meower and Scratchpad text, translate textarea placeholders, keep TTS disabled values, and guard against invisible characters`
- PR #962 (2026-11-25) `fix(i18n): match empty template holes and split adjacent Dialogue Colors toast templates`
- PR #963 (2026-11-25) `fix(i18n): fold Turkish dotted I in search and mark untranslated uppercase headings`
- PR #964 (2026-11-25) `feat(companions): resize the docked panel beside the chat`
- PR #965 (2026-11-25) `feat(scratchpad): change messages and the preset in Conversation`
- PR #966 (2026-11-25) `fix(i18n): isolate colliding UI keys, remove dead symbolic keys, and realign hotkey translations`
- PR #967 (2026-11-25) `fix(i18n): keep Meower pickers and Scratchpad session names and web sources as written`
- PR #969 (2026-11-25) `feat(scratchpad): queue follow-ups while a reply is pending`
- PR #970 (2026-11-25) `fix(i18n): translate tour macro paragraphs, missing runtime labels, 404 page, and server crash cause`
- PR #971 (2026-11-25) `fix(i18n): replace Dialogue Colors plural-ending template holes and translate undo toast`
- PR #972 (2026-11-25) `fix(changelog): give each PR its own highlights file`
- PR #973 (2026-11-25) `fix(i18n): replace core, Lorebook, and Pawthfinder plural-ending template holes`
- PR #974 (2026-11-25) `docs(changelog): add two missing localisation highlights`
- PR #975 (2026-11-25) `feat(scratchpad): share several lorebooks by hand in General`
- PR #976 (2026-11-25) `fix(openai): remove retired sora-2 video endpoint`
- PR #977 (2026-11-25) `feat(scratchpad): compare one assistant on two connections`
- PR #978 (2026-11-25) `test: clear the nightly browser check failures`
- PR #979 (2026-11-25) `feat(scratchpad): add hands-free talk mode`
- PR #980 (2026-11-25) `fix(companions): render panel cards in background to stop scroll jumps`
- PR #981 (2026-11-25) `feat(scratchpad): fit quick prompts on one row that folds away`
- PR #982 (2026-11-25) `feat(dice): add Auto roll and Auto send to the Dice Roller`
- PR #983 (2026-11-25) `feat(scratchpad): split the Context tab into Sharing, Replies and Setup`
- PR #984 (2026-11-25) `feat(dice): roll CYOA and Doors choices picked by number or from the Companion panel`
- PR #985 (2026-11-25) `fix(dice): drop the empty gap under Roll options on phones`
- PR #986 (2026-11-25) `fix(docker): build the Notes editor when the image is built`
- PR #987 (2026-11-25) `feat(chats): show a toast when automatic chat naming fails`
- PR #988 (2026-11-26) `fix(companions): keep the Companion Panel in place when it reopens`
- PR #989 (2026-11-26) `fix: resolve nightly staging browser failures and flakes`
- PR #990 (2026-11-26) `fix(security): close audit findings across server, frontend and mobile`
- PR #991 (2026-11-26) `fix(notebooks): wrap long notebook and folder names inside their pills`
- PR #992 (2026-11-26) `fix(ui): keep the left cat ear solid on cards with a backdrop`
- PR #993 (2026-11-26) `fix(i18n): translate bundled agent templates and starter kits`
- PR #994 (2026-11-26) `fix(chat-naming): give thinking models room to write the title`
- PR #995 (2026-11-26) `fix(terminal-ui): hide the Calico cat ears under Termeownal UI`
- PR #996 (2026-11-26) `fix(companion-panel): keep reopen position across slide-in and resizes`
- PR #997 (2026-11-26) `fix(companion-panel): hold reopen position while notes finish`
- PR #998 (2026-11-26) `feat(terminal-ui): bring back the cat ears and add a Hide cats switch`
- PR #999 (2026-11-26) `feat(agents): let level up and stats skip unchanged turns`
- PR #1000 (2026-11-26) `fix(companion-panel): hold reopen position until cards settle`
- PR #1001 (2026-11-26) `fix(dice): fold the hidden Dice Roller like other hidden companions`
- PR #1002 (2026-11-26) `fix(i18n): align Agents feature names, library captions, kit counts and cat-pun features across all 17 locales`
- PR #1003 (2026-11-26) `fix(chat): keep card id references working and clear nightly failures`
- PR #1004 (2026-11-27) `chore(release): prepare 1.6.0`
- PR #1005 (2026-11-27) `docs(agents): keep staging candidate wording to the handbook`
- PR #1007 (2026-11-27) `chore(release): unblock the iPhone build for 1.6.0`

### Local Commits
- `fc965a8 fix(mobile): keep the normal layout while typing in portrait`
- `28806f7 fix(mobile): stop iPhone zooming in on focused fields`
- `5a020e2 revert(mobile): remove the Reload Neconyan sidebar buttons`
- `5c50b6e revert(mobile): restore the touch layout from before #787`
- `3ed35ab revert(composer): send with Enter on touch devices again`
- `1a6ed8e fix(composer): bring back new lines on Enter for touch screens`
- `c4d4408 fix(mobile): bring back the Reload Neconyan sidebar buttons`
- `1f34701 fix(themes): give Cozy Warm's phone text box its full width`

## v1.5.7

### Highlights
- Open **Author's Note** from **Chat tools** without leaving Simple Mode. All four tabs fit on a phone, and you can open and close the editor with a keyboard.
- **Guided Swipe** and **Guided Impersonate** sit next to **Switch chat** in Simple Mode, even with the rest of the chat bar collapsed. Swipe keeps the original reply; Impersonate drafts without sending.
- Delete a picture in **Gallery**, or pick several with **Batch Edit**. Removing a Scratchpad picture from Gallery keeps the original in its saved reply.
- Scratchpad follows Quick Image Gen's **Image count** for new pictures and avatar proposals. You can choose which result to review as the avatar before saving it.
- **PixAI** supports model-matched LoRAs and a separate **Negative Prompt** in Quick Image Gen.
- PixAI only sends modes the selected model offers, and can recover finished pictures when a task's reported image address fails.
- **BotSearcher** can open `jani.com` card links and use it as a backup for JanitorAI lists and imports. JannyAI stays a separate source.
- ZIP imports can resume when the server stops while it is saving a chat.

### Merged Staging PRs
- PR #757 (2026-11-19) `ci: use pinned browser images for release checks`
- PR #758 (2026-11-19) `fix(pixai): recover images from rejected task addresses`
- PR #759 (2026-11-19) `feat(gallery): add single and batch picture deletion`
- PR #760 (2026-11-19) `fix(pixai): accept PixAI's CloudFront images and send only offered modes`
- PR #761 (2026-11-19) `ci: report browser retries and retain failed-attempt traces`
- PR #762 (2026-11-19) `ci: run browser checks nightly on staging`
- PR #763 (2026-11-19) `feat(scratchpad): make one picture per Quick Image Gen image count`
- PR #764 (2026-11-19) `ci: run a short browser smoke check on pull requests`
- PR #765 (2026-11-19) `ci: keep old and new blocking labels working during migration`
- PR #766 (2026-11-19) `ci: use one catalogue for cat-themed github labels`
- PR #767 (2026-11-19) `ci: verify all release files with one command`
- PR #768 (2026-11-19) `fix(scratchpad): let avatar proposals follow the image count`
- PR #769 (2026-11-19) `fix(simple-mode): make author's note accessible`
- PR #770 (2026-11-19) `fix(botsearcher): add jani.com as the janitorai fallback`
- PR #771 (2026-11-19) `feat(qig): support PixAI LoRAs`
- PR #772 (2026-11-19) `feat: add guided actions to the simple mode chat bar`
- PR #773 (2026-11-20) `chore(release): prepare 1.5.7`

## v1.5.6

### Highlights
- **Simple Mode** covers the whole first hour now. A new account meets Miso, Taro and Nori ('Who would you like to meet?' lets you pick Female, Male or Neutral for each), and the tour is three steps: connect, meet a character, say hello.
- Home has 'Find characters online' and 'Import a character'. In Simple Mode a found card skips the review screen and opens its chat straight away.
- Simple Mode's Connections page shows only provider, key, model, Connect and Test, with OpenRouter sign-in under the key box and everything else under 'More connection options'. Connect with no key now says so, and Test shows its result under the button.
- The Simple Mode sidebar has 'Memory', which opens 'Story so far' with a switch, 'Summarise now' and the latest summary, plus 'Updates' for checking and installing updates and Dialogue Colors for speaker colours.
- Simple Mode hides more of the power-user extras, such as the Sampling, Formatting and Mewmory tabs, Groups, Catelier and the rarer message menu items. On phones, the 'Want to keep things simple?' answers are no longer cut off.
- **Panels** replaces Background Visibility in Settings > Appearance. Each shell style starts with its own look for messages, Home cards and side panels: Windows XP, 98 and Kittyless are solid, the glass styles are frosted, and Calico and the flat styles are nearly solid.
- 'Panel opacity' and 'Panel blur' change all three surfaces at once, 'Separate surfaces' sets each one on its own, and every style remembers its own settings on that device. If you had Background Visibility set, Home asks once whether to 'Try the new defaults' or 'Keep my setting'.
- Your wallpaper shows around messages and Home cards at every setting, and Settings, Characters, Lorebooks and the other reading pages have a solid backing again. 'Letter outline' is opt-in and leaves Dialogue Colors gradients and styled HTML alone.
- Windows 98 greys pick up the accent you choose, as Windows XP already did. The theme's own accent keeps the classic silver.
- Long top bar labels slide to show the text that was cut off. 'Scroll long labels' is on by default, and reduced motion keeps them still.
- The Extensions icon is a pile of cats, and selected favourite stars fill in instead of only changing colour.
- The loading screen waits for the styles the app needs, so your Shell Style is there from the first frame and the Agents page never opens blank or unstyled. The first open after an update no longer shows old copies of some stylesheets.
- **Scratchpad** has a 'Feedback tone' slider from 'Nicer' through 'Neutral' and 'Harsher' to 'Unreasonably critical'. 'Give one assistant its own tone' lets a round table seat a kind Miso next to a merciless Taro.
- General Scratchpad can share your equipped preset as reference: tick 'Current preset' under Context. It's off by default.
- Assistants see the pictures saved in a session on follow-up messages without another upload, on Custom and CometAPI connections too. A model that refuses pictures gets a short text note instead, so the reply still arrives.
- Avatar edits name the character, persona or Scenario Note they change, and still wait for 'Review avatar' and 'Save change'.
- Pressing Send with an empty box answers your last unanswered message, new sessions use the selected Saved setup, and the floating Companion handle no longer covers Scratchpad messages.
- **Gallery** has its own place in Workspace, above Chat Archive, and can be a Quick Access shortcut or a Search result. It opens over whatever you were doing and leaves your draft alone.
- Gallery shows pictures made in Scratchpad, including older sessions, alongside Quick Image Gen history. 'Clear local history' clears only this device's history and keeps the Scratchpad pictures.
- **Quick Image Gen** can use PixAI. Tsubaki.3 is the default model, with Tsubaki.2, Haruka v2, Hoshino v2 or your own model version ID, and PixAI's paid prompt helper stays off unless you turn it on.
- Quick Image Gen no longer shows two false 'could not be saved' warnings the first time a new account opens.
- **Mewmory** uses far fewer tokens. Recall picks saved memories rather than raw chat passages ('Also offer original chat passages to recall' brings the old behaviour back), requests are smaller and new records are shorter.
- Automatic Mewmory updates follow the chat you're in, a busy or rate-limited service is paused instead of retried over and over, and finished paid work is no longer thrown away when something unrelated changes.
- Changing the model, a card or a lorebook entry no longer makes Mewmory re-read every chat. Upkeep offers 'Re-read them' with an estimate first, and 'Model use today' shows how much each job used.
- Correcting a Mewmory memory no longer drops the memories built on it, such as a character's current view of a subject, from recall. The next update reads again just the messages behind them.
- Nano-GPT's decision models, such as Jev, Kev, d3 and SubQ, can be picked for Mewmory recall and Pawthfinder without typing model IDs or addresses.
- 'Skip user messages in search cues' lets Mewmory look for memories using the characters' replies only.
- **Agents** have a new Clothing Tracker Companion that keeps a 'Scene wardrobe' card of what your persona and everyone in the scene is wearing. It ships switched off, next to Position Tracker.
- 'Skip user messages' leaves your own messages out of what a Companion or rewrite Agent reads, so 'last 10 messages' means the last 10 replies.
- The 'Reply interrupted' notice has a 'Rerun agents' button too, and both 'Rerun agents' buttons run automatic Companions again, even after you edit the reply. With 'Run companions at the same time as after-reply agents' on, they start together, as they do on a new reply.
- Reopening a chat no longer runs its after-reply Agents on the last reply a second time, and Agents that are still starting when you send no longer rewrite an older reply or a blocked impersonation draft.
- Server-written replies no longer show 'Agents did not finish' because a persona or Shell Style was saved while they ran. A Companion blocked by the provider's content filter shows its own error card while the others finish.
- The bulk 'On Companions' change can choose which companions the selected Agents work on: 'Chosen companions', 'All companions' or 'Keep each agent's choices'.
- A new 'Runs after' link takes effect on the next reply in the same chat, and Proofreader checks impersonations whenever it's switched on.
- Memory Shard is on for new accounts, summarises again only after about 30,000 more tokens instead of after every reply, and hides the messages it has summarised from the model. Mewmory still reads them. The floating Companion button waits until an automatic Companion has written its first note, so it no longer covers card buttons on narrow phones.
- The Companion Panel has jump to top and bottom buttons, and on phones the Chatroom reply box gets its full width and the Agents history controls fit on one row.
- Regex Agent Themes can search 'Tracker overrides', and a themed Chatroom feed keeps each platform's look instead of turning into one generic stream.
- **BotSearcher** has a JanitorAI source with 'Trending 24h', 'Trending 7d', 'Popular' and 'Latest', which waits for a fresh JanitorAI sign-in so the lists are the real ones.
- 'Sources and logins' inside the search window turns sites on and off and holds the BotBooru, Saucepan.ai and JannyAI logins. Your search stays put when you go back.
- **Roleplay** keeps the existing reply in view when a swipe fails before any text arrives, and a reload no longer brings back the '...' placeholder.
- On a server-written swipe or Regenerate the old reply shrinks to '...' at once instead of leaving a blank gap, and an Agent rewrite or Companion notes are no longer lost when Memory Shard is set up.
- The model name sits below the date in message headers and wraps instead of being cut off, with even spacing under the name. On phones, Copy stays on the same row as More, Edit and Delete.
- The bottom-bar persona picker has a pencil on each row that opens that persona's prompt, and the reasoning effort picker matches its look, with every level fitting on a phone.
- 'Auto' reasoning effort stays selected after a reload or a preset change, and models that reject 'None' no longer get it.
- Dialogue Colors skips obvious card titles, such as 'Your Wife Will Divorce You', in one-to-one chats, so they no longer need adding to 'Not characters'.
- **Meower** has a reasoning effort setting under Generation, keeps provider errors readable below the composer and starts a fresh attempt when you press Refresh after a failure.
- **Notebooks** on phones keeps the note list, search and New note in view, with the rest under 'Notebook options' and 'Note tools', so the note text starts on the first screen.
- On Windows, Neconyan no longer refuses to start with `DATA_ROOT_OWNED` after a few days off, when another program had taken the old server's process number.
- New accounts no longer see an 'Agents updated' notice about Pawthfinder's tools, and dragging a tool up into another sidebar section on a phone drops it where you let go instead of one row lower.
- The first Notebooks open after an install or update no longer sits on a blank page for several seconds.
- When the browser refuses to store crash reports, the advice to copy or download them before closing the page stays on screen instead of being replaced by a later, vaguer message.
- On a brand-new account, a reply the server writes in the first few seconds no longer skips its Agents and Companions with 'Agents did not finish'. It waits a moment for the account's one-time setup to save first.
- A 'Session expired' notice now says when you've been signed out, and your open page and draft stay in place.
- Translated interfaces no longer translate names you chose, so a prompt called 'Draft' or a lorebook called 'Notes' shows as written.
- Favourite connection profiles appear only under '★ Favorites', and long persona and Scenario Note names wrap instead of spilling out.
- The assistants explain Simple Mode's new pages, Panels, Feedback tone, Clothing Tracker, Gallery, PixAI and 'Skip user messages'.

### Merged Staging PRs
- PR #693 (2026-11-16) `fix(locale): keep names people choose as written`
- PR #694 (2026-11-15) `fix(image-gen): wait for app settings before the first save`
- PR #695 (2026-11-16) `fix(agents): run enabled proofreader on impersonation`
- PR #696 (2026-11-16) `feat(simple-mode): make the first hour work for newcomers`
- PR #697 (2026-11-16) `fix(catline): fill selected stars`
- PR #698 (2026-11-16) `fix(agents): keep history controls on one row`
- PR #699 (2026-11-16) `fix(scratchpad): reuse saved pictures for vision and avatar edits`
- PR #700 (2026-11-16) `feat(gallery): add workspace and quick access shortcuts`
- PR #701 (2026-11-16) `fix(simple-mode): keep updates within reach`
- PR #702 (2026-11-16) `docs(readme): refresh desktop and phone screenshots`
- PR #703 (2026-11-16) `fix(chatroom): remove the duplicate reply label`
- PR #704 (2026-11-16) `feat(agents): choose companion targets for bulk post-generation`
- PR #705 (2026-11-16) `fix(gallery): include saved Scratchpad pictures`
- PR #706 (2026-11-16) `fix(auth): show an error toast when the login session expires`
- PR #707 (2026-11-16) `perf(mewmory): cut recall and extraction token use`
- PR #708 (2026-11-16) `fix(persona): wrap long scenario note labels`
- PR #709 (2026-11-16) `fix(roleplay): keep model names visible below dates`
- PR #710 (2026-11-16) `fix(agents): apply new companion links in the current chat`
- PR #711 (2026-11-17) `feat(agents): let agents and mewmory skip user messages`
- PR #712 (2026-11-17) `feat: add Nano-GPT decisions to Mewmory and Pawthfinder`
- PR #713 (2026-11-17) `feat(windows-98): tint grey faces with the accent you pick`
- PR #714 (2026-11-17) `fix(chat): even out spacing between name, date and model`
- PR #715 (2026-11-17) `feat(roleplay): offer rerun agents on interrupted reply notices`
- PR #716 (2026-11-17) `feat(botsearcher): list JanitorAI trending cards`
- PR #717 (2026-11-17) `feat(companions): add jump to top and bottom buttons to the panel`
- PR #718 (2026-11-17) `fix(connections): avoid duplicate favourite profiles`
- PR #719 (2026-11-17) `fix(chat): keep Copy on the message action row on phones`
- PR #720 (2026-11-17) `fix(shell): restore readable reading panels in every shell style`
- PR #721 (2026-11-17) `feat(botsearcher): add Sources and logins inside the search window`
- PR #722 (2026-11-17) `fix(botsearcher): wait for the JanitorAI sign-in before fetching lists`
- PR #723 (2026-11-17) `feat(simple-mode): add dialogue colors to sidebar`
- PR #724 (2026-11-17) `fix(startup): load the styles the app needs before revealing it`
- PR #725 (2026-11-17) `feat: add tracker override search`
- PR #726 (2026-11-17) `feat(regex-agent-themes): keep chatroom platform looks in themed feeds`
- PR #727 (2026-11-17) `fix(scratchpad): recover replies and honour saved setups`
- PR #728 (2026-11-17) `fix(agents): rerun companions and retain blocked note errors`
- PR #729 (2026-11-17) `fix(roleplay): keep failed swipes on the existing reply`
- PR #730 (2026-11-17) `docs(readme): give Simple Mode its own section and refresh the screenshots`
- PR #731 (2026-11-17) `fix(backgrounds): keep the wallpaper visible at every Background Visibility`
- PR #732 (2026-11-17) `test(e2e): wait for startup and editor readiness`
- PR #733 (2026-11-17) `fix(chat): let background visibility fade message surfaces fully`
- PR #734 (2026-11-18) `fix(meower): expose reasoning effort and show provider errors`
- PR #735 (2026-11-18) `fix(reasoning): preserve auto and omit unsupported none`
- PR #736 (2026-11-17) `fix(chat): preserve dialogue gradients over visible backgrounds`
- PR #737 (2026-11-17) `feat(catline): draw extensions as a pile of cats`
- PR #738 (2026-11-17) `fix(chat): preserve styled html over wallpaper`
- PR #739 (2026-11-18) `feat(scratchpad): share the equipped preset in general`
- PR #740 (2026-11-18) `fix(scratchpad): attach saved pictures for opus 5.5`
- PR #741 (2026-11-18) `feat: add edit shortcuts to the bottom-bar persona picker`
- PR #742 (2026-11-18) `fix(notebooks): declutter the mobile workspace`
- PR #743 (2026-11-18) `feat(top-bar): scroll truncated labels by default`
- PR #744 (2026-11-18) `feat(agents): add a clothing tracker for the current scene`
- PR #745 (2026-11-18) `fix(dialogue-colors): skip obvious card titles`
- PR #746 (2026-11-18) `feat(scratchpad): add assistant feedback tone slider`
- PR #747 (2026-11-18) `fix(bottom-bar): style the reasoning effort picker like the persona picker`
- PR #748 (2026-11-18) `fix: drop stale square sizing from the View agent changes row`
- PR #749 (2026-11-18) `fix(scratchpad): let any Custom or CometAPI model see saved pictures`
- PR #750 (2026-11-18) `fix(agents): keep persona edits from failing post-reply Agents`
- PR #751 (2026-11-18) `fix(roleplay): collapse cleared replies on server swipes`
- PR #752 (2026-11-18) `feat(appearance): give each shell style its own panel look`
- PR #754 (2026-11-18) `fix(data): reclaim a Windows lease whose PID another program took`
- PR #755 (2026-11-19) `chore(release): prepare version 1.5.6`

## v1.5.5

### Highlights
- **Scratchpad** lets you save your own quick prompts, pin sessions, keep a pinned note or story tracker in each session and save Context choices as setups to reuse anywhere. New sessions take their name from the first message.
- Scratchpad sessions can branch from any message, be searched across every list and export as a Scratchpad file, Markdown or a print/PDF view, with thinking, web sources and attachments if you tick them.
- 'Try again' can redo any Scratchpad reply, not only the latest. Round-table assistants can discuss each other's answers, and 'Rehearse next reply' drafts the next story reply without advancing the story.
- A Scratchpad reply can go into the story as another version of the character's last reply.
- Scratchpad can read the web pages linked in a message, research the web over several searches, take dictation through the microphone and read replies aloud.
- Typed tools settle dice, sums and picks before the assistant reads them: `/roll`, `/calc`, `/pick` and `/now`.
- Scratchpad assistants can suggest changes to Agents, the Author's Note, regex scripts, CSS snippets, Dialogue Colors and saved Mewmory records. Each arrives as a change card to review first, and 'Review all' handles several cards together.
- General Scratchpad can read one hand-picked lorebook, and Scratchpad in a Roleplay chat can read that chat's saved Mewmory records.
- Scratchpad can edit an attached or generated picture with compatible Quick Image Gen providers, and vision models can see generated pictures when you ask for changes.
- Scratchpad can summarise older discussion automatically, keeping every saved message.
- **Mewmory** shows up in the chat: 'Used N memories' under replies, 'Mewmory for this message' in a message's More menu, 'Forget this message' and a per-chat 'Keep new messages off the record' switch.
- Mewmory has a **Story** tab with 'Previously on', open promises and a map of who is connected, plus a page for everything it remembers about one character.
- 'Ask Mewmory' answers a question from saved memories and lists the memories it used. 'Check for contradictions' lists memories that disagree. Both run only when pressed.
- The Mewmory Archive has tick boxes and bulk changes, sorting, more filters, a timeline by message, earlier versions of rewritten memories, a 'new since I last looked' strip and near-duplicate merging.
- Mewmory estimates the cost of a whole-chat update before it starts, can cap daily token use for automatic updates and exports as Markdown, as one file for every chat or into a lorebook.
- Memories can be shared with other chats of the same character. Sharing is opt-in per memory, and nothing is read into another chat until you bring it in.
- Mewmory's panel is easier to read, with sticky tabs, a settings search and folding sections. Fallback connections now take over when the main one fails, and each model role has prefill boxes.
- Mewmory remembers facts about your character without writing for them or repeating the persona in every prompt.
- A new **Translator** reply rewrite Agent returns every reply in the language you type. It ships switched off.
- Memory Shard uses about a third fewer tokens and can read Mewmory. Prompt Adherence Checker also reads the rules added by Agents and the Author's Note.
- The saved-reply warning has a 'Rerun agents' button, so a failed Agent can be retried without generating the reply again.
- The buttons above the Agents list ('Create agent', 'Browse library', 'Help me choose', 'Select') no longer ignore a press made in the first moments after the app loads.
- **Presets** has a 'New prompt' button that places the prompt where you choose, switched on, with labelled buttons throughout. Parameters is grouped into clear cards, and preset linking lives under 'Switching Presets'.
- Preset lists, templates, connection profiles, lorebook pickers and provider lists open in one searchable picker on phone and desktop.
- Presets shows 'Chat History Tokens' in its summary.
- Toggles that set a variable are filled before the prompts that read it, in replies and in Preview. MacroEnhanced's built-in macros work in server-built prompts.
- **Conversation** has a cleaner messenger layout, the typing indicator is back, and plain text quotes no longer trigger an image review warning.
- Chatroom Companion draws each style in its platform's look, and a Companion note that is a refusal counts as a failed run.
- Purrks can be deleted in bulk from the character editor.
- Server-written Roleplay replies keep finished text when you press Stop, empty at once on swipe or regenerate, and keep the chat where you were reading.
- An empty reply counts as a failed attempt instead of becoming a new swipe, and a provider that goes silent mid-reply is given up after five minutes.
- Replies that finished in the background come back reliably, and a saved connection profile no longer sends another connection's private headers.
- Quick Image Gen saves a paid image's address before downloading it, routes provider-prefixed image models correctly and sends shorter Text AI prompts.
- Narration no longer times out while waiting behind another narration, and streamed WAV audio works with more local services.
- Search boxes, the Model ID field and the background gallery respond at once, and 'reduce motion' no longer slows replies or opening a chat.
- Device sync imports large packages, finishes big imports far sooner and explains export and pairing failures.
- Background Visibility works on the Settings page, choosing a UI theme no longer makes the page jump, and iPhone popups sit properly above the keyboard.
- Scroll arrows stay attached to their tabs on phones, and the desktop Favorites bar has scroll arrows.
- Windows XP on dark themes and Slate Flat on phones have corrected colours.
- All 16 non-English languages have the missing settings and main panel translations filled, and the README translations cover the 1.5.4 features. Thanks to El Topo for both.
- The assistants explain the new Scratchpad, Mewmory, Presets and Translator features.

### Merged Staging PRs
- PR #593 (2026-11-10) `fix(generation): repair defects found auditing server-side generation`
- PR #594 (2026-11-11) `fix(media): save a paid image address before downloading it`
- PR #595 (2026-11-11) `fix(generation): close three small gaps left by the generation audit`
- PR #596 (2026-11-11) `fix(speech): repair queue timeouts, streamed wav and alltalk addresses`
- PR #597 (2026-11-11) `fix(roleplay): keep continued chunks on Stop and Agent rewrites`
- PR #598 (2026-11-11) `fix(conversation): time out silent providers and stop duplicate asides`
- PR #599 (2026-11-11) `fix(roleplay): honour a Stop made during the automatic decision`
- PR #600 (2026-11-11) `fix(roleplay): empty a server reply at once on regenerate or swipe`
- PR #601 (2026-11-11) `fix(slate-flat): fill hovered Guided Gen buttons with the accent on phones`
- PR #602 (2026-11-11) `fix(quick-image-gen): route prefixed image models through responses`
- PR #603 (2026-11-11) `fix(windows-xp): tint dark raised cards instead of greying them`
- PR #604 (2026-11-11) `fix(roleplay): treat an empty reply as a failed attempt`
- PR #605 (2026-11-11) `feat(quick-image-gen): trim text ai prompts and free natural style`
- PR #606 (2026-11-11) `perf(motion): stop reduced motion slowing replies and chat opening`
- PR #607 (2026-11-11) `fix(roleplay): clear notes and the blank space on a server swipe`
- PR #608 (2026-11-11) `fix(scratchpad): share Home persona picks and retry image replies`
- PR #609 (2026-11-11) `fix(chat): keep the viewport steady through server swipes and rewrites`
- PR #610 (2026-11-11) `feat(scratchpad): add your own quick prompts`
- PR #611 (2026-11-11) `feat(scratchpad): add a reply as a version of the last story reply`
- PR #612 (2026-11-11) `feat(scratchpad): pin sessions and name them from the first message`
- PR #613 (2026-11-11) `feat(scratchpad): let try again redo any reply`
- PR #614 (2026-11-11) `feat(scratchpad): choose what a session export includes`
- PR #615 (2026-11-11) `feat(scratchpad): read a reply aloud`
- PR #616 (2026-11-11) `feat(scratchpad): review all change cards of a reply together`
- PR #617 (2026-11-11) `feat(scratchpad): let round-table assistants discuss their answers`
- PR #618 (2026-11-11) `feat(scratchpad): read the web pages linked in a message`
- PR #619 (2026-11-11) `feat(scratchpad): search the sessions of every list`
- PR #620 (2026-11-11) `feat(scratchpad): branch a session from an earlier message`
- PR #621 (2026-11-11) `feat(scratchpad): save context choices as reusable setups`
- PR #622 (2026-11-11) `feat(scratchpad): add typed tools for dice, sums and picks`
- PR #623 (2026-11-11) `feat(scratchpad): dictate a message with the microphone`
- PR #624 (2026-11-11) `feat(scratchpad): suggest changes to agents`
- PR #625 (2026-11-11) `feat(scratchpad): suggest changes to the author's note`
- PR #626 (2026-11-11) `feat(scratchpad): suggest changes to regex scripts`
- PR #627 (2026-11-12) `feat(scratchpad): suggest changes to css snippets`
- PR #628 (2026-11-12) `feat(scratchpad): share a hand-picked lorebook in general`
- PR #629 (2026-11-12) `fix(chat): keep server reply headers steady`
- PR #630 (2026-11-12) `feat(scratchpad): suggest changes to dialogue colours`
- PR #631 (2026-11-12) `feat(scratchpad): read saved mewmory records`
- PR #632 (2026-11-12) `fix(persona-picker): stop persona rows squashing their chips`
- PR #633 (2026-11-12) `feat(scratchpad): keep a pinned note or story tracker`
- PR #634 (2026-11-12) `fix(chatroom): draw each style in its platform's look`
- PR #635 (2026-11-12) `feat(scratchpad): summarise older discussion automatically`
- PR #636 (2026-11-12) `feat(scratchpad): rehearse the next story reply`
- PR #637 (2026-11-12) `fix(chatroom): keep a board post's comment line inside its post`
- PR #638 (2026-11-12) `fix(settings): fix background slider, theme jump and avatar layout`
- PR #639 (2026-11-12) `perf(ui): keep search boxes responsive while typing`
- PR #640 (2026-11-12) `feat(scratchpad): export a session as pdf or print`
- PR #641 (2026-11-12) `feat(scratchpad): correct saved mewmory records after review`
- PR #642 (2026-11-12) `fix(shell): show the shell style's top bar during the workspace splash`
- PR #643 (2026-11-12) `feat(mewmory): add archive bulk changes, filters, versions, review and merge`
- PR #644 (2026-11-12) `fix(scratchpad): preserve reading position after image review`
- PR #645 (2026-11-12) `feat(scratchpad): let the model research the web over several searches`
- PR #646 (2026-11-12) `feat(mewmory): show memories in the chat and keep messages off the record`
- PR #647 (2026-11-12) `fix(agents): keep prefilled reasoning out of Agent replies`
- PR #648 (2026-11-12) `feat(mewmory): estimate updates, cap daily use and add exports`
- PR #649 (2026-11-12) `feat(mewmory): add a story view with recap, promises and a connection map`
- PR #650 (2026-11-12) `feat(mewmory): ask memories, check contradictions and share across chats`
- PR #651 (2026-11-12) `feat(mewmory): make the memory panel easier to read and get around`
- PR #652 (2026-11-12) `feat(agents): trim Memory Shard and let it read Mewmory`
- PR #653 (2026-11-12) `fix(prompts): fill setvar toggles before prompts that read them`
- PR #654 (2026-11-13) `fix(presets): move preset linking into Parameters`
- PR #655 (2026-11-13) `fix(mewmory): add shared tab scroll controls`
- PR #656 (2026-11-13) `fix(mobile): keep rail scroll arrows on their rail while the page scrolls`
- PR #657 (2026-11-13) `fix(companion): fail a run when the note is a refusal`
- PR #658 (2026-11-13) `perf(connections): stop the model ID field lagging while typing`
- PR #659 (2026-11-13) `feat(agents): add a Translator reply rewrite agent`
- PR #660 (2026-11-13) `feat(mewmory): remember the player without taking control`
- PR #661 (2026-11-13) `fix(mewmory): keep scroll controls attached to sticky tabs`
- PR #662 (2026-11-13) `fix(popups): drop doubled safe-area gaps above the iOS keyboard`
- PR #663 (2026-11-13) `fix(mewmory): stop repeating the player persona in prompts`
- PR #664 (2026-11-13) `feat(scratchpad): let vision models inspect generated images`
- PR #665 (2026-11-13) `docs(readme): add the 1.5.4 sections to the translations`
- PR #666 (2026-11-14) `fix(locale): make nine semicolon captions translatable`
- PR #667 (2026-11-13) `fix(prompts): resolve variables in prompt previews`
- PR #668 (2026-11-13) `feat(presets): tidy the presets panel and make new prompts painless`
- PR #669 (2026-11-13) `feat(parameters): tidy the parameters tab into clear cards`
- PR #670 (2026-11-14) `feat(presets): open chat completion presets in a searchable picker`
- PR #671 (2026-11-14) `feat(presets): show chat history tokens in the summary`
- PR #672 (2026-11-14) `feat(scratchpad): support image editing with compatible providers`
- PR #673 (2026-11-14) `feat(agents): rerun agents from the saved-reply warning`
- PR #674 (2026-11-14) `fix(mewmory): make fallbacks work, add prefills and settings search`
- PR #675 (2026-11-14) `feat(ui): open select lists in the shared searchable picker`
- PR #676 (2026-11-14) `fix(lorebooks): clarify and align advanced entry settings`
- PR #677 (2026-11-14) `fix(custom-css): align the generation prompt with the interface`
- PR #678 (2026-11-14) `fix(prompts): keep agent inspection within the panel`
- PR #679 (2026-11-14) `fix(mewmory): keep tabs steady during memory updates`
- PR #680 (2026-11-14) `fix(macros): support macroenhanced built-ins on the server`
- PR #681 (2026-11-14) `fix: repair staging regressions and stabilise browser tests`
- PR #682 (2026-11-14) `fix(companions): keep history controls on one row`
- PR #683 (2026-11-14) `feat(purrks): add selective bulk deletion`
- PR #684 (2026-11-14) `fix(agents): include surrounding prompt rules in adherence checks`
- PR #685 (2026-11-14) `fix: align background controls and keep Mewmory in place`
- PR #686 (2026-11-14) `feat(favourites): add shared desktop scroll controls`
- PR #687 (2026-11-15) `fix(backgrounds): load the gallery at once and fix three browser tests`
- PR #688 (2026-11-15) `fix(sync): import large packages, speed up big imports and clear up export and pairing failures`
- PR #689 (2026-11-15) `fix(conversation): tidy the messenger layout and restore typing`
- PR #690 (2026-11-15) `fix(locale): fill missing settings and main panel translations`
- PR #691 (2026-11-15) `chore(release): prepare version 1.5.5`

## v1.5.4

### Highlights
- **Device sync** can transfer selected data between separate installations using an encrypted file, WebDAV, a secret GitHub Gist or direct pairing. Each method stays off until enabled, and transfers run only when requested.
- Device sync shows conflicting copies for review, keeps encrypted recovery copies and can recover an interrupted transfer without silently choosing the newest timestamp.
- Catline icons have rounder cat shapes and larger drawings while keeping their controls the same size.
- The **JannyAI** browser stays inside its BotSearcher panel instead of spilling into the surrounding page.
- **Prompting Lab** and **World Info Lab** use section buttons on phones, making their pages easier to reach.
- The chat keeps its reading position while Agents rewrite replies, including Roleplay previews and message redraws.
- The chat also keeps its reading position on desktop when the reply controls close after a group reply.
- Background artwork shows through the chat by default on new installations and wherever the setting was never chosen.
- NanoGPT requests keep the service tier that matches the billing choice sent with the same request.
- Phone drawers release their saved height after a slow close, so a closed drawer no longer keeps stale sizing.
- Chat decorations pause when their messages are off screen, and empty expression sprites stop refreshing unnecessarily.
- **Regex Agent Themes** uses stepped glow animations to reduce continuous animation work.
- The assistants explain Device sync setup, supported data, conflicts and recovery.
- Declining a connection profile or preset's reverse proxy points to that profile or preset, rather than the main connection settings.
- DeepSeek's reasoning hint translates as one complete caption instead of being split at a semicolon.
- Interrupted image-change Undo attempts explain how to check Change history without implying that another change was made.
- Proxy, Undo and blocked-swipe messages have corrected wording and translations across all 16 languages.

### Merged Staging PRs
- PR #583 (2026-11-09) `feat(icons): draw catline icons 25% larger`
- PR #584 (2026-11-10) `fix(botsearcher): contain the jannyai browser panel`
- PR #585 (2026-11-10) `fix(labs): replace phone page dropdowns with buttons`
- PR #586 (2026-11-10) `fix(chat): keep the viewport steady during agent rewrites`
- PR #587 (2026-11-10) `feat(sync): add four opt-in device sync methods`
- PR #590 (2026-11-10) `fix(chat): keep the NanoGPT tier with the request's billing choice`
- PR #591 (2026-11-10) `fix(backgrounds): show artwork by default`
- PR #592 (2026-11-10) `fix(copy): correct five messages and fill their translations`

## v1.5.3

### Highlights
- Cat-themed line icons now use thinner outlines so their small details stay visible. Companion ears sit outside the head, Expressions has rounder happy and sad cats, and Connections and Stars have curled tails.
- **Stop** uses a large filled square with cat ears, and the Send paw has filled pads so both controls are easier to recognise.
- Startup shares icon and common template downloads, keeping the request count below its existing limit.
- **Backgrounds** adds theme-matched pictures, bulk deletion and **Restore defaults** for missing bundled wallpapers.
- **Background Visibility** lets the wallpaper show through chat messages on phones as well as desktop.
- Background transparency controls now change the Home and chat canvas, and **Background Opacity** also fades the theme's own wallpaper.
- **Mewmory → Recall** shows the actual selected text before the score and selection reason, including neighbouring passages added to the prompt.
- Exported message screenshots keep their selected Catline icons.
- **Regex Agent Themes** styles tracker Companion cards as well as trackers in the chat.
- **Plot Compass** can co-direct a story using global, character or group, and chat objectives. Each objective has its own switch, so you can stop using it without deleting the text.
- **Scratchpad** keeps alternative replies with arrows to move between versions instead of discarding the previous answer.
- **Scratchpad → Context → Reply prefills** lets you supply the beginning of an answer, including a separate Kimi K3/K3.1 partial prefill.
- **Scratchpad** previews HTML and CSS from replies and supported proposed edits before you save anything.
- **Author's Note** keeps separate character-note libraries for each persona, and only shows the equipped persona's notes.
- **Agents** remembers its selected page and folded categories when reopened.
- Popped-out **Companion** windows fold or unfold when you tap their header.
- Server-run Roleplay replies keep their formatting and reading position when an Agent fails after the main reply finishes.
- **Conversation** no longer asks for image review when a reply quotes ordinary text.
- Saved chats reopen correctly when a character's filename contains spaces.
- **Forbid External Media** is easier to find from the chat settings.
- Character creator notes fit their window, while the Purrks connection picker and Dialogue Colors gradient picker use their available space correctly.
- Windows shell pages and Slate Flat keep their captions, accent colours and icons readable.
- Sunken Reef and idle speech and guide features do less unnecessary work while you're reading.
- The README and handbook have fresh phone and desktop screenshots, including Agents and a staged Proofreader example with change history.

### Merged Staging PRs
- PR #552 (2026-11-08) `fix(chat): preserve spaces in saved card filenames`
- PR #555 (2026-11-08) `feat(backgrounds): add theme-matched backgrounds and controls`
- PR #556 (2026-11-08) `feat(regex-themes): theme tracker companions`
- PR #557 (2026-11-08) `fix(chat): improve background visibility on messages`
- PR #558 (2026-11-08) `feat(agents): let plot compass co-direct scoped stories`
- PR #559 (2026-11-09) `perf(sunken-reef): reuse resolved colours during animation`
- PR #560 (2026-11-09) `feat: preview scratchpad html and fit creator notes`
- PR #565 (2026-11-09) `perf(extensions): stop unnecessary idle speech and guide checks`
- PR #566 (2026-11-09) `fix(roleplay): preserve regex formatting after server agent failures`
- PR #567 (2026-11-09) `fix(purrks): expand the connection profile dropdown`
- PR #568 (2026-11-09) `fix(slate-flat): keep the top-bar accent and icons visible`
- PR #569 (2026-11-09) `fix(agents): remember page and collapsed category preferences`
- PR #570 (2026-11-09) `fix(conversation): prevent image review for ordinary text quotes`
- PR #571 (2026-11-09) `fix(chat): make the global external media setting easy to find`
- PR #572 (2026-11-09) `fix(botsearcher): compact and scope the jannyai import notice`
- PR #574 (2026-11-09) `feat(icons): replace font awesome with cat-themed svgs`
- PR #575 (2026-11-09) `fix(shell): align windows pages and repair caption colours`
- PR #577 (2026-11-09) `fix(dialogue-colors): keep the gradient target dropdown compact`
- PR #578 (2026-11-09) `fix(authors-note): scope visible notes to the equipped persona`

## v1.5.2

### Highlights
- **Bun 1.4.0 or later** is now required when you run Neconyan with Bun, and prereleases of 1.4.0 such as `1.4.0-canary.1` are refused. Older Bun versions stop before the server starts, explain the known crash in Structured Prefill, and point to Node 24, which is still supported.
- **Structured Prefill** in Formatting turns your assistant prefill or a separate starter template into a reply pattern. **Ready-to-use preset** holds five built-in starting points; your saved **Prefill presets** list starts empty. For a first try, tick **Use a separate starter template**, put `I feel [[opt:calm|curious]]. [[keep]]` in **Starter template**, and turn on **Use Structured Prefill**.
- **Structured Prefill** can enforce the pattern with **Provider schema** where the provider supports it, or use **Instructions (best effort)** elsewhere. The status says whether the reply matched, and **Continue overlap** stops a continuation repeating the join. A mismatch keeps the reply and reports it.
- **Conversation games** adds Chess and Connect Four against the characters in the current DM, plus Minesweeper and Picross when you want to puzzle alone. Each branch keeps its own board, and the characters can see the seats, turn and board.
- **Conversation** branch controls now sit centred under their chat card, and the empty Pals list puts its cat above a centred caption instead of wrapping the caption beside it.
- The Conversation message area now sits in a translucent, inset panel, so the wallpaper shows through while messages keep their own bubbles. Starlight Conservatory uses a flat tint instead of a gradient, which avoids stripes in WebKit.
- **Push notifications** are opt-in per device and account. Pick **Push notifications** under Settings → System & Device → Notifications to show toasts and new Conversation DMs on the lock screen or in the notification shade. Browser notifications need HTTPS or localhost; on iPhone and iPad, add Neconyan to the Home Screen first. The Android and iPhone apps use local notifications and need their local server running.
- Blocking the optional notifications module no longer stops Neconyan from loading. If a content blocker blocks it, the app still starts, the notification control is unchecked and disabled, and its status says why. Logging out while the module is blocked still turns off the local and cached notification record.
- **Scratchpad** can attach up to eight text files, PDFs or images to a message from the composer. PDFs share their selectable text, images need an image-capable model, and prepared content is capped at 2 MiB per message.
- **Scratchpad** can review and save edits to the shared preset, including prompt modules and Text Completion template fields, without overwriting newer preset changes.
- The **Scratchpad** header stays readable on phones and narrow desktop panels. Its buttons move below the heading when they need room, and longer headings wrap instead of covering them.
- **Catelier** shares writing style, connection and prefill choices, length targets, NSFW guidance, prompt set, custom instructions, portrait guidelines and the Creator name across drafts. Private character text, notes and proposals stay in their draft.
- **Catelier** exports **Download character JSON** as a Character Card V3 and includes an embedded portable lorebook when the draft has one. Private notes and linked book files stay out; use the private draft backup for draft-only material.
- Companions that keep notes in later replies can use **Insert the block at depth** to place one labelled notes block a chosen number of messages from the newest reply. Setting a depth switches kept notes to **One labelled block**; leaving it blank uses the agent's Position and Depth fields.
- A failed settings load now shows a readable **Neconyan could not finish loading** panel with the actual error, **Retry startup** and **Read report**, instead of reloading the page in a loop. The older WebKit cache and module panel still offers **Clear frontend cache and reload** and **Continue anyway**.
- Saved server replies recover more reliably. A completed Mewmory-prepared reply interrupted after the provider result can finish saving, including its after-reply Agents, without another paid request.
- A resumed Roleplay preview now stays below the last saved message after a reload, or keeps its existing position for a replacement reply, instead of appearing above the greeting when it arrives before the saved chat has drawn.
- Roleplay chat stays readable after its messages appear, instead of blanking for a moment and fading back in. This covers solo and group chats, including opening from Home, and the arrival motion stays.
- A server reply that ends with a provider error or content filter keeps the text that arrived and its display Regex formatting, marks the outcome, and skips automatic after-reply Agents rather than throwing the reply away.
- Old server-side job records no longer block new server Roleplay or image work after their jobs have left the ledger. Neconyan stops reserving their full media slot once the job is gone, while the saved history and proofs stay untouched. This fixes the stuck reservation case; a genuinely full media budget can still refuse new work.
- **Jev** reuses an identical completed decision for up to 24 hours in one bounded server cache, with separate Mewmory and Pawthfinder keys. Changing the scene, candidates, model or connection asks again; changing the threshold reuses the stored scores.
- **Starlight Conservatory** now adds a small sparkle burst when you tap, with a softer cursor trail and foreground twinkles. Reduced Motion still keeps the overlay still.
- The **Custom CSS** assistant's guidance now covers the current shell styles, the Conversation layout and the phone layout rules. It is told to preserve your existing shell, palette, wallpaper, fonts and cat visibility unless you ask for a change.
- Pill shell styles keep their panel corners inside the window, so rounded panels no longer clip at the edge.
- The phone tour card no longer pans sideways when you drag it.

### Merged Staging PRs
- PR #511 (2026-11-06) `fix(personas): clarify chat and character lock badges`
- PR #512 (2026-11-06) `ci(e2e): balance release checks across 20 test groups`
- PR #513 (2026-11-06) `fix(e2e): correct field focus and isolate release checks`
- PR #514 (2026-11-06) `feat(scratchpad): edit presets and copy every code block`
- PR #515 (2026-11-06) `fix(kimi): detect partial prefill for bracket-labelled models`
- PR #516 (2026-11-06) `feat(scratchpad): attach files and images from the composer`
- PR #517 (2026-11-07) `feat(prefill): add native structured reply templates`
- PR #518 (2026-11-07) `fix(formatting): pair the sections and drop the blank bands`
- PR #519 (2026-11-07) `feat(formatting): give structured prefill its own section`
- PR #520 (2026-11-07) `fix(presets): stop pill shells clipping the prompt list`
- PR #521 (2026-11-07) `feat(prefill): add presets, guided setup and reply checks`
- PR #522 (2026-11-07) `fix(catelier): share settings across drafts and export ccv3 cards`
- PR #523 (2026-11-07) `feat(conversation): play games with the current chat characters`
- PR #524 (2026-11-07) `fix: recover saved replies and show readable startup failures`
- PR #525 (2026-11-07) `feat(agents): add companion depth insertion for kept notes`
- PR #526 (2026-11-07) `fix(quick-image-gen): surface provider refusals during prompt rewrites`
- PR #527 (2026-11-07) `fix(shell): cap panel rounding in pill styles`
- PR #528 (2026-11-07) `fix(tour): stop the phone card panning sideways`
- PR #529 (2026-11-07) `fix(prefill): send starter requests with captured stopping strings`
- PR #530 (2026-11-07) `perf(retrieval): cache jev decisions for mewmory and pawthfinder`
- PR #531 (2026-11-07) `feat(starlight): add sparkle bursts to mobile taps`
- PR #532 (2026-11-07) `fix(roleplay): report server reply errors and retain display regex`
- PR #533 (2026-11-07) `feat(notifications): add opt-in push alerts across platforms`
- PR #534 (2026-11-07) `fix(starlight): soften cursor effects and lift foreground twinkles`
- PR #535 (2026-11-07) `fix(startup): tolerate blocked optional notifications`
- PR #536 (2026-11-07) `fix(generation): release unusable media reservations`
- PR #537 (2026-11-08) `chore(release): prepare the 1.5.2 help and release notes`
- PR #538 (2026-11-08) `fix(runtime)!: require Bun with safe timed pattern checks`
- PR #539 (2026-11-08) `fix(roleplay): keep resumed previews after saved messages`
- PR #540 (2026-11-08) `test(e2e): settle settings and inspect visible controls`
- PR #541 (2026-11-08) `perf(startup): defer optional prefill controls and game rules`
- PR #542 (2026-11-08) `fix(conversation): centre controls and add a translucent message pane`
- PR #543 (2026-11-08) `fix(custom-css): update the assistant styling guidance`
- PR #544 (2026-11-08) `docs(changelog): record the remaining release highlights`
- PR #545 (2026-11-08) `fix(roleplay): prevent chat flicker after messages appear`
- PR #546 (2026-11-08) `test(e2e): correct conversation and scratchpad checks`
- PR #547 (2026-11-08) `fix(scratchpad): keep the narrow header readable`
- PR #548 (2026-11-08) `docs(assistants): clarify accent button contrast`
- PR #549 (2026-11-08) `docs(changelog): record the final layout fixes`
- PR #550 (2026-11-08) `docs(assistants): cover final release changes`
- PR #551 (2026-11-08) `fix(release): fall back for pinned native downloads`

## v1.5.1

### Highlights
- **Scratchpad** can now create as well as edit. Ask an assistant for a new persona and review its name, description and title, or share your persona and ask for a new **Scenario Note**. **Save change** creates it. A new persona uses the default portrait and your selected persona stays selected, and a new note is saved to the persona without being switched on. Saving the same suggestion again doesn't make a duplicate.
- **Quick Actions** can pin any page the main search finds, including Catelier, Notebooks, Scratchpad, the chat modes and the Handbook, alongside the settings shortcuts. Simple Mode now keeps Quick Actions in the sidebar and lets you edit it, and the desktop and phone lists stay separate.
- The Android app now clears a data folder lock left behind by an earlier run, so a server closed without warning no longer sends it into a start loop that only clearing the app's data could end. It still refuses when the earlier server may be running or the lock holds anything the app never writes, and the Android failure page now says what to do. The iPhone app clears a leftover lock the same way. Each refusal names the lock fields that differed, and a clearance is logged in **server.log**.
- The iPhone app stops retrying by itself after a page crash, a failed page load or a failed local sign-in. **Try again** and **Share startup log** stay available, including after you return from another app. The startup log survives relaunches, records the last startup step, timings, device details and recent activity, hides credentials it recognises, and can be shared even if the local server never started. The shared report includes the end of the server log.
- **Quick Image Gen** now sends GPT Image 2.6 Sunburst and Flare through the Responses image route, as it already did for the 2.5 names. Choosing either model in the GPT Image provider with a proxy URL generates a picture instead of returning an error from the plain images endpoint.
- Setting up update checks for an extension no longer touches the installed copy until its update history is ready. A failed download or a locked file leaves the extension and its history as they were, and temporary folders stay out of the extension list.
- The round persona picture at the left of the bottom bar now shows a new image as soon as you replace it, rather than keeping the old one until the page reloads.
- **Pawthfinder** keeps the lore it already picked for a reply when you swipe or regenerate it, instead of paying the retrieval model to choose the same lore again. **Reuse the lore when swiping** is on by default under Pawthfinder settings and needs Tool Mode or Predictive Pipeline; turn it off to pick lore fresh for every swipe. A changed message, a different lorebook or a failed retrieval still picks lore again, and the reuse lives in the open page, so the first swipe after a reload asks again.

### Merged Staging PRs
- PR #502 (2026-11-06) `fix: protect extension setup and stop iPhone startup retry loops`
- PR #503 (2026-11-06) `feat(scratchpad): create personas and scenario notes`
- PR #504 (2026-11-06) `fix(android): let the app reclaim its own leftover data lock`
- PR #505 (2026-11-06) `feat(quick-actions): add searchable pages and simple mode access`
- PR #506 (2026-11-06) `fix(ios): let the app reclaim its own leftover data lock`
- PR #507 (2026-11-06) `fix(quick-image-gen): route GPT Image 2.6 through Responses`
- PR #508 (2026-11-06) `chore(release): prepare 1.5.1 for release`
- PR #509 (2026-11-06) `fix(persona-bar): refresh the persona image after an avatar change`
- PR #510 (2026-11-06) `feat(pathfinder): reuse lore retrieval when swiping`

## v1.5.0

### Highlights
- **Catelier** is a new character studio. Start a private draft, answer its questions before generating, then accept one proposed field while the rest is still being written. You can regenerate a field with optional revision notes, accept alternate greetings one at a time, and compare draft changes with your library. Nothing reaches your library until **Save to library**.
- Catelier can start a reply with a saved **Prefill**, use a separate **Partial prefill** for Kimi K3 and K3.1 Pro, and show **Live model output** while it writes. Refusals, cancellations and cut-off replies stay out of the draft, and a server connection keeps writing after you close the page.
- Characters gain **Purrks**: switchable traits, moods, keyword triggers or Scene AI directions. **Extract from card** finds existing traits and Orb fragments without a model request, and **Create switchable Purrks on import** adds them switched off.
- **Thinking Reply Recovery** is a bundled Agent, off until you enable it, that writes the missing reply when a model finishes thinking and returns no text. Your other after-reply Agents and Companions then work on the recovered reply, and you can also run it by hand on an old thinking-only message.
- Agents now have their own **Agent prefills** section. **Extra messages** accepts `[system]`, `[user]` or `[assistant]` role lines, and **Kimi K3 / K3.1 partial prefill** can seed reasoning with `<think>` or supply the start of the answer, following model overrides and fallback connections.
- **Scratchpad** can edit every character card field, and with **Your persona and Scenario Notes** shared it can also propose persona details, Scenario Note text and reviewed persona or note avatars. Each suggestion needs **Save change** before anything is written.
- **Jev** decision models now have saved presets in Mewmory and Pawthfinder, with memory focus and window controls in Mewmory. A saved connection profile can supply the model, so retrieval can use a smaller, cheaper connection than the reply.
- The **Chat Style** and **Shell Style** pickers now show preview cards for every option, so you can see the message layout or miniature window before applying it. Previews follow your palette and accent, and the choice still saves as before.
- Settings now have **Bottom Bar Buttons**, where you can hide, show and reorder the persona bubble, reasoning button, chat switcher, search field, scroll buttons and chat actions. The layout is saved for this browser and **Reset to defaults** brings everything back.
- **Scenario Notes** can each have their own avatar. While a note is active, new Roleplay and Conversation messages use its picture, and earlier messages keep theirs. Exporting a PNG or JSON persona card embeds the full picture; Backup your personas to a file stores only the path to the saved picture, not the image itself. The picture is kept at the size you chose, so it stays sharp when zoomed and on Ripple; notes set before this update keep their smaller copy until you choose the picture again.
- **Starlight Conservatory** and **Sunken Reef** are new shell styles, with an animated night sky and an ocean scene. Both keep your chosen palette and accent, and the creatures stay behind your messages.
- Saving a connection profile or Chat Completion preset with a reverse proxy now asks **Connecting To Proxy** once for that address. Declining stops the profile or preset from being saved or imported, and a confirmed address is not asked about again.
- On native DeepSeek, an explicit **None** now turns thinking off for DeepSeek v4 Pro and DeepSeek Flash, so the reply length controls stop reserving room for reasoning. DeepSeek Flash offers only the effort levels it actually uses, and a request with no effort still counts as thinking.
- When the Android app cannot start its local server, the failure page now shows the reason the server recorded, such as an unfinished identity repair, instead of saying no cause was supplied. The line is written as **Could not start Neconyan:** followed by the reason and **Saved data has been kept.**
- Typing is smoother in the Roleplay and Conversation composers, the message editor, Author's Note, persona details, Agents searches, Prompting Lab and tag searches. Display work now waits for a short pause instead of redrawing on every key.
- **Save memory in the background** is an optional switch under Settings > System & Device > Memory and performance, off by default and saved per device. When you switch away it releases older off-screen messages and reusable caches, then restores the chat and your reading position; drafts, edits and active replies are protected.
- If the page fails to finish starting twice in a row, Neconyan now opens a safe start screen before loading the app. From there you can read the crash report, start in low-memory mode or clear the cached app files, instead of the browser reloading too fast to read anything. iPhones caught in a startup crash loop switch to low-memory mode automatically unless you turned it off.
- The **View agent changes** icon no longer disappears when after-reply Agents finish while the tab is in the background.

### Merged Staging PRs
- PR #402 (2026-11-02) `fix(composer): contain the accent and finish the Cozy Warm border`
- PR #403 (2026-11-02) `feat(appearance): add previews to the chat style picker`
- PR #404 (2026-11-02) `feat(mobile): make swipeable button rows easier to discover`
- PR #405 (2026-11-02) `fix(roleplay): retain reasoning effort on server replies`
- PR #406 (2026-11-02) `fix(archive): restore loading and refresh the native layout`
- PR #407 (2026-11-02) `fix(connections): keep model selection from resetting scroll`
- PR #408 (2026-11-02) `feat(settings): let miso help choose settings`
- PR #409 (2026-11-02) `fix: restore rail taps and immediate composer scrolling`
- PR #410 (2026-11-02) `feat(agents): recover replies from completed thinking`
- PR #411 (2026-11-02) `feat(agents): move dice roller into companions`
- PR #412 (2026-11-03) `feat(creator): add a draft character and lorebook workspace`
- PR #413 (2026-11-02) `fix(agents): keep the page still when toggling agents`
- PR #414 (2026-11-03) `fix(mewmory): avoid copying the search index when hiding messages`
- PR #415 (2026-11-03) `fix(mobile): keep rail scroll lines on their rail when a sibling grows`
- PR #416 (2026-11-03) `chore: set staging version to 1.5.0`
- PR #417 (2026-11-03) `fix(storage): clean up empty ownership directories after failed creation`
- PR #418 (2026-11-03) `fix(shell): align page titles and close controls`
- PR #419 (2026-11-03) `fix(prompting-lab): keep sidebar labels readable`
- PR #420 (2026-11-03) `fix(agents): restore thinking reply recovery`
- PR #421 (2026-11-03) `feat(agents): redesign companion connections controls`
- PR #422 (2026-11-03) `feat(creator): match format picker to field selector pills`
- PR #423 (2026-11-03) `feat(catelier): ask questions before generating`
- PR #424 (2026-11-03) `fix(agents): complete manual thinking reply recovery flow`
- PR #425 (2026-11-03) `feat(catelier): add prefills and live model output`
- PR #426 (2026-11-03) `fix(catelier): reject model refusals before applying replies`
- PR #427 (2026-11-03) `feat(scratchpad): edit all character card fields`
- PR #428 (2026-11-03) `fix(scratchpad): align session action buttons`
- PR #429 (2026-11-03) `feat(catelier): add granular proposal review controls`
- PR #430 (2026-11-03) `feat(agents): improve prefill settings and add Kimi partial prefills`
- PR #431 (2026-11-03) `fix(agents): show companion tracker portraits`
- PR #432 (2026-11-04) `feat(mewmory): add Jev decision presets and memory focus controls`
- PR #433 (2026-11-04) `feat(shell): add animated Starlight Conservatory shell style`
- PR #434 (2026-11-04) `feat(pathfinder): add Jev decision model presets`
- PR #435 (2026-11-04) `fix(time-machine): use account-relative snapshot deletion paths`
- PR #436 (2026-11-04) `ci(github): stop Miso runs cancelling other pull requests`
- PR #437 (2026-11-04) `feat(shell-styles): calm the Starlight Conservatory sky`
- PR #438 (2026-11-04) `fix(agents): preserve agent change history when replies end early`
- PR #439 (2026-11-04) `feat(characters): add switchable character card Purrks and Orb fragment import`
- PR #440 (2026-11-04) `fix(jev): fix direct connections and server retrieval logs`
- PR #441 (2026-11-04) `fix: keep model icons next to the first timestamp only`
- PR #442 (2026-11-04) `feat(appearance): add previews to shell style options`
- PR #443 (2026-11-04) `feat(pathfinder): add option to disable World Info keyword activation`
- PR #445 (2026-11-04) `docs: translate readme`
- PR #446 (2026-11-04) `feat(appearance): add 30 esoteric accent profile seeds`
- PR #447 (2026-11-04) `fix(creator): show the streaming live reply at the top of the section`
- PR #448 (2026-11-04) `fix(catelier): accept plain-text coverage summaries`
- PR #449 (2026-11-04) `test: repair current browser test failures`
- PR #450 (2026-11-04) `fix(purrks): stop the phone bottom bar clipping the badge`
- PR #451 (2026-11-04) `perf: reduce repeated chat rendering and library work`
- PR #452 (2026-11-04) `test(resumable): pin eviction order, 504 resume attempts and Stop while resuming`
- PR #453 (2026-11-04) `refactor(editor): remove duplicate empty placeholder attributes`
- PR #454 (2026-11-04) `fix(i18n): translate the chat rename failure message`
- PR #455 (2026-11-04) `fix(welcome): show one message when a recent chat rename fails`
- PR #456 (2026-11-05) `fix(chat): build each request from one settings snapshot`
- PR #457 (2026-11-05) `fix(reasoning): let an explicit None turn off DeepSeek v4 Pro reasoning`
- PR #458 (2026-11-05) `fix(nanogpt): keep a declared reasoning effort on Claude models`
- PR #459 (2026-11-04) `feat(catelier): keep writing on the server after closing the page`
- PR #460 (2026-11-04) `fix(import): restore windows imports and enable zip app updates`
- PR #461 (2026-11-04) `fix(android): prevent startup and export crashes`
- PR #462 (2026-11-04) `fix(agents): use refusal fallbacks and keep successful parallel edits`
- PR #463 (2026-11-05) `fix(image-review): say when a change was already undone`
- PR #464 (2026-11-05) `fix(image-input): treat a shown group image refusal as handled on send`
- PR #465 (2026-11-05) `fix(notebooks): drop the note share that ends soonest past the limit`
- PR #466 (2026-11-05) `fix(localisation): prefer the most specific caption pattern`
- PR #467 (2026-11-05) `fix(chat): read stopping strings and prefill with the settings snapshot`
- PR #468 (2026-11-05) `fix(reasoning): treat None as thinking off for native DeepSeek Flash`
- PR #469 (2026-11-05) `fix(proxy): confirm a profile or preset proxy when it is saved`
- PR #470 (2026-11-05) `docs: refresh the readme and assistant help for 1.5.0`
- PR #471 (2026-11-05) `test(chat): load the proxy helpers in the stopping-strings snapshot tests`
- PR #472 (2026-11-05) `docs(readme): restore the decorative section banners`
- PR #473 (2026-11-05) `fix(reasoning): treat deepseek-flash with no effort as thinking`
- PR #474 (2026-11-05) `fix(reasoning): list none in the deepseek effort hint`
- PR #475 (2026-11-05) `feat(settings): add and reorder bottom chat bar buttons`
- PR #476 (2026-11-05) `docs(readme): bring the translations in line with the new README`
- PR #477 (2026-11-05) `fix(personas): defer description redraws while typing`
- PR #478 (2026-11-05) `fix(settings): improve style previews and keep cards rectangular`
- PR #479 (2026-11-05) `fix(personas): align the scenario note editor header`
- PR #480 (2026-11-05) `fix(proxy): save presets with the proxy address you approved`
- PR #481 (2026-11-05) `fix(authors-note): defer panel redraws while typing`
- PR #482 (2026-11-05) `feat(scratchpad): edit personas, avatars and scenario notes`
- PR #483 (2026-11-05) `feat(personas): give scenario notes their own avatars`
- PR #484 (2026-11-05) `fix(dialogue-colors): hide unequipped personas`
- PR #485 (2026-11-05) `fix(proxy): wait for approval before updating a profile's proxy`
- PR #486 (2026-11-05) `fix(personas): preserve scenario note avatar detail`
- PR #487 (2026-11-05) `perf(frontend): avoid repeated redraws across workspaces`
- PR #488 (2026-11-05) `feat(shell-styles): add the Sunken Reef ocean shell style`
- PR #489 (2026-11-05) `feat(scratchpad): copy individual markdown blocks`
- PR #490 (2026-11-05) `fix(roleplay): recover thinking-only replies after a chat save`
- PR #491 (2026-11-05) `fix(shell-styles): keep Sunken Reef creatures behind messages`
- PR #492 (2026-11-05) `feat(memory): add optional background memory saving`
- PR #493 (2026-11-05) `fix(android): name the cause when the local server cannot start`
- PR #494 (2026-11-05) `perf(typing): stop per-keystroke redraws in editors and composer`
- PR #495 (2026-11-05) `fix(chats): rework Hush spacing and correct style descriptions`
- PR #496 (2026-11-05) `perf(startup): avoid repeated scans and serial template loads`
- PR #497 (2026-11-05) `fix(personas): keep scenario note portraits at full size`
- PR #498 (2026-11-05) `fix(startup): offer a safe start after repeated browser crashes`
- PR #499 (2026-11-05) `fix(agents): keep the changes badge after returning to the tab`
- PR #500 (2026-11-06) `chore(release): prepare 1.5.0 for release`

## v1.4.1

### Highlights
- **Author's Note** now has four tabs: **This chat**, **Character**, **Persona** and **New chats**, with a summary of what reaches the prompt. You can combine several character notes and keep a different selection for each persona. Persona notes are also reachable from Persona Management and the composer Persona picker.
- The chat name above the message box opens a searchable list of the current character's or group's saved chats, with previews and message counts. **Name chats automatically** replaces dated chat names after six messages by default, once the app is idle. Each title usually uses one request to the current model, with a second attempt if the structured response fails; names you chose yourself stay as they are. Change the threshold or switch it off under **Chat & Writing > Chat & messages > Chat window**.
- **Edit sidebar** appears beside each section heading on desktop and in the phone drawer. Move buttons between sections, hide them with **X**, or use **Restore defaults**. Hiding a button doesn't delete its page or data.
- **Tag Management** has **Tags & Folders** and **Characters & Groups** tabs, searchable tags and cards, folder grouping, tag merging and bulk assignment. **Prune**, **Backup**, **Restore** and **Undo** help with tidying the library without editing every card separately.
- **UI Theme** has searchable palette previews and **All**, **Dark** and **Light** filters, with 115 Regex Agent tracker themes available as full interface themes. Relationship and Ethereality tracker cards have their faithful layouts back, and accent buttons and narrow search controls remain readable across more shell styles.
- **Reasoning Effort** in Connections and the composer uses the levels a model supports across NanoGPT, OpenRouter and supported native providers. Models without an effort setting disable the setting in Connections and hide the composer button, while keeping your saved choice for other models; models that require reasoning don't offer **None**.
- **Agents** shows an **Agent updates ready** banner with **Update all** and **Dismiss**. Updating includes edited built-in agents after a warning, so check that warning before replacing your changes. **Chatroom** Companions gain polls, room events and direct viewer replies. A poll option fills the reply box; **Send reply** makes one Companion request without adding a message to the main chat.
- Interrupted replies keep their partial prose or thinking, including when the response limit is reached before any prose appears. Neconyan explains early endings, stalled streams and connection loss, and never cancels a running held reply to make room for another. Refused or failed swipes no longer leave swiping locked, and Doom tracker callbacks work again.
- **Mewmory** waits for running Agents before hiding older messages, preserves reading progress and avoids redundant work. Companion notes wait for scrolling to stop before clearing older notes, and fallback errors appear instead of blank replies.
- Damaged Notebook files no longer discard Scratchpad replies or block **Blank note**. Desktop sessions load over plain HTTP again, NovelAI V5 and Gemini image settings are corrected, and account, file and outbound request boundaries have tighter checks. In-app help links now point to the Neconyan handbook.

### Merged Staging PRs
- PR #345 (2026-10-30) `fix(gemini): omit the image settings when none are set`
- PR #346 (2026-10-30) `fix(agents): report fallback errors instead of a blank companion reply`
- PR #347 (2026-10-30) `fix(gemini): send empty image settings when none are saved`
- PR #348 (2026-10-30) `fix(scratchpad): keep the reply when a notebook file is damaged`
- PR #349 (2026-10-30) `fix(gemini): leave out empty image settings for older image models`
- PR #350 (2026-10-30) `fix(scratchpad): stop always adding the note title to note discussions`
- PR #351 (2026-10-30) `fix(notebooks): offer Blank note when saved templates can't be read`
- PR #352 (2026-10-30) `fix(notebooks): tidy share-again messages and the Back to note label`
- PR #353 (2026-10-30) `fix(mewmory): wait for running agents before hiding older messages`
- PR #354 (2026-10-30) `fix(mewmory): stop auto-hide skipping replies and hiding unread messages`
- PR #355 (2026-10-30) `test(mewmory): wait for the accent fade before measuring contrast`
- PR #356 (2026-10-30) `fix(images): explain integrity failures on the image checks`
- PR #357 (2026-10-30) `fix(notebooks): say an ended share is no longer shared`
- PR #358 (2026-10-30) `fix(quick-image-gen): send NovelAI V4 prompt structures for V5 models`
- PR #359 (2026-10-30) `fix(lorebooks): give the Lorebook settings bar a solid background`
- PR #360 (2026-10-30) `fix(agents): wait for scrolling to stop before clearing older notes`
- PR #361 (2026-10-30) `fix(chat): never leave swiping locked after a refused or failed swipe`
- PR #362 (2026-10-30) `fix(appearance): persist shell style with account settings`
- PR #363 (2026-10-30) `fix(tide): keep collapsible panels readable`
- PR #364 (2026-10-30) `fix(mewmory): preserve reading progress and avoid redundant work`
- PR #365 (2026-10-30) `fix(chat): say why a rename is refused when Scratchpad is damaged`
- PR #366 (2026-10-31) `fix(rail): give the phone rail icon buttons a 44px tap area`
- PR #367 (2026-10-31) `fix(generation): say when a streamed reply ends early and keep the rest`
- PR #368 (2026-10-31) `fix(generation): never cancel a running reply to make room for a new one`
- PR #369 (2026-10-31) `fix(generation): catch stalled streams and bound resume waits`
- PR #370 (2026-10-31) `fix: support Doom tracker and explain replies cut off while reasoning`
- PR #372 (2026-10-31) `fix(startup): load desktop sessions over plain http`
- PR #373 (2026-10-31) `fix(roleplay): preserve partial prose and thinking-only replies`
- PR #374 (2026-10-31) `feat(authors-note): redesign panel and surface persona notes`
- PR #375 (2026-10-31) `perf(qig): speed up png validation`
- PR #376 (2026-10-31) `fix(regex-themes): preserve accent button contrast across shells`
- PR #377 (2026-10-31) `perf: reduce repeated work in chat search and reply cleanup`
- PR #378 (2026-10-31) `fix(extensions): align tool settings navigation`
- PR #379 (2026-10-31) `feat(agents): add chatroom polls, events and direct viewer replies`
- PR #380 (2026-10-31) `feat(agents): show an update banner that updates every agent`
- PR #381 (2026-10-31) `feat(regex-agent-themes): restore faithful relationship and ethereality layouts`
- PR #382 (2026-11-01) `feat(themes): ship Regex Agent tracker themes as UI themes`
- PR #383 (2026-11-01) `feat(settings): add automatic theme palette previews`
- PR #384 (2026-11-01) `fix(composer): follow the accent on the XP send button`
- PR #385 (2026-11-01) `fix(generation): report connection loss before a reply appears`
- PR #386 (2026-11-01) `feat(sidebar): edit sections in place and remove buttons`
- PR #387 (2026-11-01) `fix(characters): preserve name ownership when the input moves`
- PR #388 (2026-11-01) `fix(nanogpt): honour declared reasoning effort support`
- PR #389 (2026-11-01) `feat(characters): add native tag and folder manager`
- PR #390 (2026-11-01) `fix(sidebar): show edit controls in the phone drawer`
- PR #391 (2026-11-01) `feat(reasoning): share supported effort choices across providers`
- PR #392 (2026-11-01) `feat(authors-note): mix several character notes per persona`
- PR #393 (2026-11-01) `fix(security): harden account, file and outbound request boundaries`
- PR #394 (2026-11-01) `docs(help): point in-app help links at the Neconyan handbook`
- PR #395 (2026-11-01) `feat(chat): add a searchable composer chat browser`
- PR #396 (2026-11-01) `feat(chat): name chats automatically with the current model`
- PR #397 (2026-11-01) `fix(shell): align character and lorebook page headers`
- PR #398 (2026-11-01) `docs(readme): refresh screenshots and add version and language links`
- PR #399 (2026-11-01) `fix(meower): uncramp actions and add accent-aware message borders`
- PR #400 (2026-11-01) `fix(regex-themes): keep search navigation readable in narrow panels`

## v1.4.0

### Highlights
- Group scenes now have a **Scene Director** that picks up to three speakers or hands the scene back to you. **Let them talk** continues for one to eight replies, **Ensemble** writes a whole scene in one request and splits it into character messages, and you can mark who is present, keep whispers to their recipient, give any member a Narrator or game master role, and regenerate as another member. Characters also keep to their own lines by default. The Director makes its own model request before a reply when it is on, so a small, fast profile helps.
- **Where replies are written** under Settings > Chat & messages > Replies lets you keep supported solo, group and guided replies in the browser (the default) or on the server; a server reply, including its after-reply Agents, finishes after you close the page or your phone sleeps. Replies that use Notebook context still go to the server even when you pick the browser. If that route cannot include your page prompts, Neconyan explains why instead of generating a reply missing instructions.
- The standalone **iPhone app** is now in the project: it bundles Node.js, the server and the interface, keeps chats and settings on the phone, and needs no other computer. Backup ZIPs picked in the app are copied into its storage and imported by the server, and page-written replies keep going with silent audio when you leave. The project includes an unsigned device build and an iOS release workflow that produces the IPA for sideloading; it is not an App Store build.
- **Mewmory** can keep recent chat by message count instead of tokens, starting at 10 messages and leaving older ones out of the prompt in batches of 5 once they are recorded; the saved chat keeps them. Every tab opens with a status card, the next reply's memories sit at the top of Now, and Archive leads with search. Fallback connections and one shared profile now cover every text role, trackers are restated in Mewmory's own words, and new memories keep two to four sentences of detail.
- **Agents** gains **Vitals**, a game-style Companion for Health, Satiety, Hydration, Energy and Morale that arrives installed but switched off. **Help me choose** asks Taro four questions and recommends agents without an AI request, Companion notes can open in draggable, collapsible windows, and the list now sorts by plain-language type instead of two competing filters.
- **Prompt Adherence Checker** is a new after-reply agent, off until enabled, that rewrites lines against the prompts switched on in the active preset and makes its own model request when it runs. **Parallel Off-Screen (Extended)** is a new tracker, also off, that instead adds longer prompt text for three short off-screen scenes to the normal reply, so it makes no separate request. **Vitals** also makes its own model request when it runs, and other tracker repairs may call a model too. Refusals now skip after-reply Agents and Companions, and tracker runs try saved fallback connections when a reply is unusable.
- **Dice Roller** is on by default, with its dice button first beside the message box. Roll d4 to d100 with up to four dice, a bonus, difficulty and advantage or disadvantage; the result adds a short roll line and a system note so the model writes the outcome as settled fact without mentioning dice or numbers. Switch it off under Extensions > Manage extensions.
- **Time Machine** is now a list and detail view with snapshot cards, kind filters, a history timeline and field-by-field comparisons; phones swap between the list and one snapshot instead of squeezing both. **Quick Image Gen** puts status, prompt, Style, Configuration and Generate in one Create card, with Gallery, History, Logs and Quick setup underneath and settings behind tabs.
- **Google Font** now has separate pickers for body text, headings, chat messages and code, each with presets and a custom Google Font option, plus **Reset all fonts**. The sidebar has a **Reorder** button beside Workspace, and buttons can move between sections, such as Persona into Workspace.
- **Stay open in the background** is an opt-in Android browser switch, off by default, that plays a sound too quiet to hear while Neconyan is hidden so Chrome is less likely to unload the tab. It costs battery, shows a media notification and can pause music in other apps, and it is hidden in the Android app.
- **Server replies** no longer keep their reserved 72 KiB after you stop them or once they drop out of job history, so the no-room error from those abandoned reservations no longer blocks new replies. Failure cards now say what happened instead of showing 'Reply stopped' and the server's internal wording, and replies survive stops and navigation.
- Account backups and imports no longer stop at the old fixed 8 GiB limits or 32 GiB retained-file quotas, Android's **Update APK** control works again, and Visual Novel Mode now works in Ripple and keeps the composer on screen on phones.
- Phones do less work: touch handlers no longer cancel taps after a ghost touch, closed panels and lab pages no longer leave the page inert, and Agents, Regex Agent Themes, chat watchers and hidden polls stop rebuilding work in the background. Disabled speech providers wait until you open their settings or use speech controls instead of loading during startup. A chat load that stalls for eight seconds now offers Home instead of leaving its loading dialogue over the page.
- **Kimi K3.1 Pro** is recognised for partial prefill, reasoning and reply cleanup, including `kimi-k3.1-pro` and `kimi-k3.1-pro-highspeed`, and both IDs are in the native Moonshot model list.

### Merged Staging PRs
- PR #265 (2026-10-21) `fix(agents): stop swipes rerunning agents from an earlier reply`
- PR #266 (2026-10-21) `fix(agents): stop rerun agents staying blocked after a finished reply`
- PR #267 (2026-10-21) `feat(expressions): let the agent name the character on shared cards`
- PR #268 (2026-10-21) `fix(chat-styles): fill the Ripple avatar frame with the expression`
- PR #269 (2026-10-21) `fix(scratchpad): make composer actions icon-only`
- PR #270 (2026-10-21) `fix(generation): keep partial text and stop agents on provider filter`
- PR #271 (2026-10-22) `feat(groups): add directed scenes, whispers and ensemble replies`
- PR #272 (2026-10-21) `fix(generation): save agent-edited continuations and stop blocked ret…`
- PR #273 (2026-10-22) `feat(agents): add Prompt Adherence Checker for enabled preset prompts`
- PR #274 (2026-10-22) `fix(groups): tidy the group editor, greetings, speaker bar and director`
- PR #275 (2026-10-22) `feat(mobile): help Neconyan stay open in the background on Android`
- PR #276 (2026-10-22) `fix(botsearcher): keep {{user}} in private JannyAI imports`
- PR #278 (2026-10-22) `fix(scratchpad): share story messages whole or not at all`
- PR #280 (2026-10-22) `fix(mewmory): omit the Gemini 3 thinking level when no effort is set`
- PR #281 (2026-10-23) `fix(roleplay): reconnect unchanged files after moving data`
- PR #282 (2026-10-23) `fix(distiller): recover from failed and cleared jobs`
- PR #283 (2026-10-23) `feat(sidebar): add a reorder button and allow moves between sections`
- PR #285 (2026-10-23) `fix(authors-note): stop typing in the note scanning the whole page`
- PR #286 (2026-10-23) `fix(termux): retry transfer checks after temporary timestamp changes`
- PR #287 (2026-10-24) `fix(storage): prevent false authoring save conflicts on exfat drives`
- PR #288 (2026-10-24) `feat(kimi): add K3.1 Pro partial prefill support`
- PR #289 (2026-10-24) `fix(generation): stop agents when a provider ends a reply with an error`
- PR #290 (2026-10-24) `feat(mewmory): add fallback and shared profiles, restate trackers`
- PR #291 (2026-10-24) `feat: add Parallel Off-Screen (Extended) tracker`
- PR #292 (2026-10-25) `feat(chat): choose where replies are generated`
- PR #293 (2026-10-25) `perf: reduce repeated chat, settings and navigation work`
- PR #294 (2026-10-25) `feat(quick-image-gen): rework the panel around a create card and settings tabs`
- PR #295 (2026-10-26) `fix(ios): tidy the top bar and composer in the home-screen app`
- PR #296 (2026-10-26) `fix(ios): keep status-bar sampling active without a safe-area inset`
- PR #297 (2026-10-26) `fix(ios): keep composer corners clear of the screen edge`
- PR #298 (2026-10-26) `fix(backup): allow account downloads beyond fixed binary quotas`
- PR #299 (2026-10-26) `fix(settings): tighten category tab spacing`
- PR #300 (2026-10-26) `fix(android): restore apk update controls`
- PR #301 (2026-10-26) `fix(import): remove fixed archive and retained-file size quotas`
- PR #302 (2026-10-26) `fix(server): apply auto-stash choices and show changed files`
- PR #303 (2026-10-26) `fix(updater): ignore generated account backup downloads`
- PR #304 (2026-10-26) `fix(agents): keep companion actions in one row on ios`
- PR #305 (2026-10-26) `feat(time-machine): rework the popup into a list and detail layout`
- PR #306 (2026-10-27) `fix(agents): finish manual Agent actions on the server`
- PR #307 (2026-10-27) `feat(compact-mode): make Compact Mode compact everywhere`
- PR #308 (2026-10-27) `fix(visual-novel): make Visual Novel Mode work in Ripple and on phones`
- PR #309 (2026-10-27) `feat(appearance): choose Google Fonts for headings, chat and code`
- PR #310 (2026-10-27) `fix(agents): keep Send usable while Agents finish a reply`
- PR #311 (2026-10-27) `feat(ios): add a standalone sideloadable iPhone app`
- PR #312 (2026-10-27) `fix(sync): repair legacy data for github folder sync`
- PR #313 (2026-10-27) `ci(ios): build the iphone app for main releases`
- PR #314 (2026-10-27) `fix(agents): stop redrawn companion cards from resaving the chat`
- PR #315 (2026-10-27) `fix(agents): preserve accepted input when retrying companions`
- PR #316 (2026-10-27) `fix(roleplay): keep replies the server stopped or could not save`
- PR #317 (2026-10-27) `fix(roleplay): use the Agents stop while server Companions run`
- PR #318 (2026-10-27) `perf(phone): fix tap-swallowing freezes and trim main-thread work`
- PR #319 (2026-10-28) `fix(send): show the user's message before the Roleplay routing check`
- PR #320 (2026-10-28) `perf(frontend): reuse templates, translations and model rows`
- PR #321 (2026-10-28) `perf(backend): reuse unchanged catalogue and image settings reads`
- PR #322 (2026-10-28) `feat(mewmory): add recent-message windows and clearer controls`
- PR #323 (2026-10-28) `feat(mewmory): make status, next reply and search easy to find`
- PR #324 (2026-10-28) `test(mewmory): match the new prompt labels`
- PR #325 (2026-10-28) `fix: repair prompt rendering and staging test failures`
- PR #326 (2026-10-28) `fix(agents): run Companions in the page when the server has no room`
- PR #327 (2026-10-28) `fix(roleplay): stop colour rewrites cancelling server replies`
- PR #328 (2026-10-28) `fix(roleplay): free space held by unsaved replies and explain failures`
- PR #329 (2026-10-28) `fix(roleplay): free room held by stopped replies on every write`
- PR #330 (2026-10-28) `fix(roleplay): preserve regex rules on recovered server replies`
- PR #331 (2026-10-28) `fix(roleplay): retain server replies across stops and navigation`
- PR #332 (2026-10-29) `fix(botsearcher): allow imports after a reply finishes`
- PR #333 (2026-10-29) `fix(agents): skip after-reply agents when the reply is a refusal`
- PR #334 (2026-10-29) `feat: add Vitals companion and Dice Roller extension`
- PR #335 (2026-10-29) `fix(personas): keep scenario note toggles from jumping the viewport`
- PR #336 (2026-10-29) `fix(connections): remove outdated reply formats`
- PR #337 (2026-10-29) `feat(agents): add draggable collapsible companion windows`
- PR #338 (2026-10-29) `fix(agents): keep the companion run button accented in every shell style`
- PR #339 (2026-10-29) `feat(agents): add taro's agent recommendations`
- PR #340 (2026-10-29) `fix(agents): keep Send working while Agents finish a streamed reply`
- PR #341 (2026-10-29) `feat(agents): sort agents by plain-language type`
- PR #342 (2026-10-29) `fix(agents): try fallbacks for unusable tracker replies`
- PR #343 (2026-10-29) `fix(custom-css): refresh accent and font prompt guidance`
- PR #344 (2026-10-29) `chore(release): prepare 1.4.0 readiness`

## v1.3.7

### Highlights
- Added opt-in **Simple Mode**, offered by Nori before a new account's first tour. It keeps chat, characters, connections, Presets, Lorebooks, Agents, Notebooks and Scratchpad visible. It hides Mewmory, Chat Archive, Extensions, the other Fine-tuning pages, the Characters & Lore, Appearance, Quick Actions and Troubleshooting sidebar groups, and extra composer controls. Nothing is deleted or disabled. **Show all features** brings the full layout back, and existing accounts keep their current layout.
- Added **Position Tracker** and **Visual Map** Companions. Position Tracker groups people by place, with their exact spot, activity and distance from you; Visual Map draws nearby places around your location, with character pins, a travel trail and a compass. Both carry the previous note forward and appear switched off on new and existing accounts. Each run makes a separate model request, so enable only the ones you want to pay for.
- **Expressions Agent** now classifies new persona messages using the persona's own expression set and saves the chosen portrait with the message. Each classification makes an extra request through the Agent's connection, in the background instead of delaying the character's reply. The bundled template is now version 2; existing copies can use the update badge on their Agent card or **Update All**. Updating the template is optional.
- **Tide** messages have readable cards on desktop and tablets, with tighter headers, stable spacing and reply controls that fit the layout. Downloaded message images keep the full card instead of cutting off its last lines. The collapsed desktop sidebar and its headings line up properly too.
- The Android browser composer stays inside the visible screen after switching apps, including with **Movable panels** enabled. On iPhone Safari, turning **Movable panels** off no longer leaves an empty band above the keyboard, and the Home Screen app no longer doubles the home-bar gap.
- A **Thinking...** label appears while a streamed reply has no text or visible reasoning yet, including on older Safari versions without the newer visibility check. Tool calls keep their own thinking when a provider sends reasoning between calls, instead of mixing it across the chain. **Interleaved Thinking** now works with Custom OpenAI-compatible connections as well as OpenRouter; it's off by default, and your provider must accept reasoning in tool-call messages.
- Server-run replies do less preparation: the repeated chat save is skipped when nothing changed, preview details load alongside the save, and dialogue colours are resolved earlier. Conversation reactions no longer compare the entire chat after every completed reply. Character libraries read card text without decoding the whole image, and unchanged operation records are reused when listing jobs.
- Mewmory waits 30 seconds before its first background scan, reuses unchanged chat and Story archives correctly, and gives page requests time to run during long catch-ups. Scene matching also avoids repeatedly splitting the same text.
- Image refusals now show the review notice on browser sends, open the correct review without a stale save, and avoid a second error toast from Deep Swipe or Guided Correction. Prompt Manager no longer reports a hidden error when an image is refused. The image controls and refusal notices have updated German, Italian and Portuguese translations.
- Scratchpad character drafts recover notes and alternate greetings when a model puts them inside the character object or uses the saved-card spelling. You still review the card before creation; conflicting or invalid values are rejected.
- **Time Machine** no longer mistakes its own snapshot update for a settings change on another device. Settings saves and replies can continue during capture, and the returned snapshot list keeps your newer local choices. Real changes from another device still stop a conflicting save.
- Fixed character saves on exFAT drives, file-picker cancellation closing its parent popup, and Notes list editing with unfinished frontmatter. Connection profile **Edit selected** and **Delete selected** now scroll with the desktop page.

### Merged Staging PRs
- PR #234 (2026-10-19) `fix(chat): give tide messages a readable card on desktop and tablet`
- PR #235 (2026-10-19) `fix(composer): keep the phone composer visible after app switching`
- PR #236 (2026-10-19) `perf(roleplay): show server-run replies sooner`
- PR #237 (2026-10-19) `fix(character): keep exFAT saves working after temp-file rename`
- PR #238 (2026-10-20) `perf(mewmory): keep startup responsive while memories catch up`
- PR #239 (2026-10-20) `fix(composer): keep the full-height iOS shell when MovingUI is on`
- PR #240 (2026-10-20) `perf(characters): speed up the first page load on small servers`
- PR #241 (2026-10-20) `fix(composer): end the iOS shell at the bottom of the visible area`
- PR #242 (2026-10-20) `fix(chat): show thinking while waiting for streamed output`
- PR #243 (2026-10-20) `feat(shell): add opt-in Simple Mode offered by Nori to new users`
- PR #244 (2026-10-20) `docs(readme): refresh screenshots and add Simple Mode`
- PR #245 (2026-10-20) `fix(expressions): classify persona messages with their own sets`
- PR #246 (2026-10-20) `fix(connection-profiles): let edit and delete selected scroll on desktop`
- PR #247 (2026-10-20) `fix(popup): keep file picker cancel from closing parent popup`
- PR #248 (2026-10-20) `fix(deep-swipe): suppress second toast on image refusal`
- PR #249 (2026-10-20) `fix(prompt-media): open refusal review without a stale chat save`
- PR #250 (2026-10-20) `fix(notes): keep list editing with unclosed frontmatter`
- PR #251 (2026-10-20) `fix(quick-image-gen): translate image refusal toast prefixes`
- PR #252 (2026-10-20) `feat(agents): add Position Tracker companion`
- PR #253 (2026-10-20) `feat(agents): add Visual Map companion`
- PR #254 (2026-10-20) `fix(chat): keep each tool call's own thinking in interleaved reasoning`
- PR #255 (2026-10-20) `fix(i18n): translate the image features into Portuguese`
- PR #256 (2026-10-20) `fix(i18n): translate the image features into Italian`
- PR #257 (2026-10-20) `fix(i18n): translate the image features into German`
- PR #258 (2026-10-20) `fix(scratchpad): recover misplaced character notes and greetings`
- PR #259 (2026-10-20) `fix(chat): show the image refusal notice on browser sends`
- PR #260 (2026-10-20) `fix(prompt-manager): stop a hidden error when images are refused`
- PR #263 (2026-10-20) `fix(sidebar): align the collapsed desktop rail and its headings`

## v1.3.6

### Highlights
- Ordinary Roleplay, Story, group, regenerate, continue and swipe replies now run in the browser again, including Guided Response and Guided Swipe. The first words and reasoning show as soon as they arrive, instead of waiting for the provider's next chunk. Conversation mode, protected corrections, Deep Swipe, background calls and replies that need Notebook context still run on the server.
- If you leave the tab while a browser reply is running, even before the first words arrive, the server keeps reading the response and the chat collects the finished reply when you come back. The server keeps its copy until the chat confirms the save, so a failed save doesn't mean paying for the reply again. **Stop** still cancels everything.
- A tab left open across a server update now notices when you come back to it. If nothing is happening it saves your settings and reloads itself; if you're generating, editing or typing, an **Update ready** toast waits for you to tap it.
- Added **Rerun agents** to a reply's **More** menu. It repeats the after-reply Agent pass without generating another reply, follows your **Run together** or **Run one at a time** choice, keeps your own edits and replaces the old generated blocks instead of stacking new ones. **Undo** restores the reply from before the rerun.
- Fixed server replies that streamed in correctly, then saved as raw tracker placeholders with no Agents run. The dialogue colours extension saving its counts mid-reply made the reply think your account data had changed.
- Scratchpad can search the web before answering. Turn on **Web** beside the message box (off by default, saved per session) and pick **Brave Search**, **SearXNG**, **NanoGPT (Linkup)**, **Exa**, **Tavily** or your own **Custom address** under **Context → Web search**. Only the message you're sending goes to the search service, trimmed to 400 characters, and the reply cites its numbered sources. Lorebook entries now fold under each lorebook, and Context and Sessions no longer slide sideways on phones. An opened **Swipes** list under a message in **Context** now stays open when Context refreshes in the background, instead of snapping shut while you pick versions.
- **Macro Enhanced** is now a full page with **Playground**, **Reference**, **My macros**, **This chat** and **Setup** tabs. Playground expands text without a model request, and My macros builds reusable macros with named arguments for everywhere, this browser, a character or one chat. Miso, Taro and Nori can write a macro for you, which you review and preview before it's saved in this browser, and there's an editable template pack of eleven greetings, scene starters, checks and writing nudges.
- The Regexes page has the Neconyan look, and you can describe a rule in plain words and let a connection profile draft it. The editor opens with the rule filled in and **Test Mode** running on an example, so you can check it before saving, and **Improve rule** fixes one you already have. Nothing is overwritten if the model's answer isn't a usable rule.
- Mewmory settings save automatically, including number fields, model roles and credentials, and a failed save keeps your edits for a retry. **Hide old messages automatically** now hides older history each time visible history reaches the configured trigger.
- Calico Light finally looks like Calico Light again, with a light workspace rail and a darker accent and border for contrast. Since 16 September the stock theme had been treated as a custom one. AI Custom CSS now writes light and dark rules that apply on every theme, not only stock Calico.
- Pawthfinder's settings page has the Neconyan look, with the on/off switch above its status line and compact Read / Write / Delete permission rows on phones.
- Completed replies no longer vanish with aggressive message unloading on, and your reading place holds while controls appear.
- Automatic Conversation summaries wait quietly while saved images or quotes need review, instead of logging the same error every 30 seconds.
- **Review chat images** fits on phones: long and translated button labels wrap instead of running off the edge, choosing a replacement file has a proper **Import** button, and closing the file picker no longer closes the whole review.
- Editing or hiding a message with automatic translation off no longer saves and reloads the chat a second time. Mewmory's automatic hiding had been setting it off after replies.
- Quick Image Gen's separate Text AI now defaults to 32,000 tokens and accepts up to 64,000, so long image prompts aren't cut off. Installs still on the old 500 default move to the new one; values you chose yourself are kept.
- Less repeated work on desktop and phones: resizing the window no longer reloads the chat list, large character libraries rebuild much faster, and scrolling, closed menus, extension work and Android startup do less in the background.

### Merged Staging PRs
- PR #210 (2026-10-17) `fix(mewmory): autosave settings and honour the hiding threshold`
- PR #211 (2026-10-18) `test(i18n): keep image tests valid once translations land`
- PR #212 (2026-10-18) `feat(macros): rebuild the native macro workbench`
- PR #213 (2026-10-18) `perf(mobile): reduce Android and iOS rendering and startup work`
- PR #214 (2026-10-18) `perf(desktop): reduce rendering and library loading work`
- PR #215 (2026-10-18) `feat(macroenhanced): add assistant packs and browser authoring`
- PR #216 (2026-10-18) `fix(quick-image-gen): raise Text AI max tokens default`
- PR #217 (2026-10-18) `feat(scratchpad): add web search with saved sources`
- PR #218 (2026-10-18) `ci(github): post Miso merge verdicts from staging`
- PR #219 (2026-10-18) `ci(github): trigger Miso from staging pushes`
- PR #220 (2026-10-18) `ci(github): run Miso on pull request events`
- PR #221 (2026-10-18) `feat(agents): rerun after-reply agents from the message menu`
- PR #222 (2026-10-18) `fix(chat): keep completed replies visible with aggressive unloading`
- PR #223 (2026-10-18) `fix(conversation): defer automatic summaries awaiting image review`
- PR #224 (2026-10-18) `fix(generation): recover browser replies after leaving the tab`
- PR #225 (2026-10-18) `fix(chat): prefer browser replies and show first streamed content`
- PR #226 (2026-10-19) `fix: keep server replies' agents running and reload stale pages after updates`
- PR #227 (2026-10-19) `feat(pawthfinder): give the settings page a Neconyan look`
- PR #228 (2026-10-19) `feat(regex): draft rules with a connection profile on a neconyan-style page`
- PR #229 (2026-10-19) `fix(theme): revive Calico Light and fix custom CSS tone selectors`
- PR #230 (2026-10-19) `fix(scratchpad): tidy the Context tab and add more web search options`
- PR #231 (2026-10-19) `fix(chat): keep the echo user header as narrow as the character's`
- PR #232 (2026-10-19) `fix(ui): keep image review buttons readable on phones`

## v1.3.5

### Highlights
- Every single-choice model menu is now a searchable list on phones and desktop. Type part of a name or model ID, press Enter for the first match, or scroll the full catalogue; lists are no longer cut off at 50 models. Favourites sit in their own group with a star at the right edge, and the rest are grouped by family worked out from the model ID, so a new release lands in the right group without an update. OpenRouter, ElectronHub and AIMLAPI keep their own vendor groups, and NanoGPT names start with the source that hosts the model.
- Added search to the Companion panel. It filters by companion name and latest note, says how many companions match, and leaves unfinished drafts and expanded notes alone. Escape clears the search first, then closes the panel.
- A failed Agent, Companion, translation or automatic speech step no longer throws away a finished Roleplay reply. Completed Agent changes are kept when they can be applied; if an Agent changed after a restart before the final save, the reply is saved as the model wrote it, without those edits. The main request is never repeated to repair a helper failure. You do not need to regenerate.
- Replies kept by 1.3.4.1's **Recovered reply** card are saved automatically on the first normal start after updating, using the reply that was already paid for. If the chat changed or the saved result can't be verified, the old copy stays in job history instead of overwriting your edit. There's no new recovery card or restore button, and the main model isn't asked again.
- Post-reply Agents start as soon as the main reply finishes, with pending Companion cards naming what is about to run. A finished note grows its message without moving your place in the chat, and opening a chat still lands on its newest reply.
- Server-written replies now follow **Screen updates per second** instead of redrawing twice a second, so long replies scroll more smoothly. Lower that setting if a phone struggles.
- The completed reply's token and reasoning counts update before Companions finish, instead of keeping an earlier streaming count while they run.
- Reworded the image input and repair screens. **Don't send chat images to the model** covers every picture in your chats, **Review chat images** opens the right chat after a refusal, and **Change history** uses **Prepare a converted copy**, **Save a copy as it is**, **Finish this change** and **Undo change**. The screens can be translated now.
- Rejected non-image input and truncated PNG/TIFF headers before caption decoding, fixing cases that could hang or stop the server.
- Only the selected speech provider loads at startup, reducing background requests while keeping speech available in Roleplay and Conversation.

### Merged Staging PRs
- PR #200 (2026-10-17) `fix(model-search): show favourites as a star and keep the keyboard down`
- PR #201 (2026-10-17) `feat(models): searchable, auto-grouped model lists for every backend`
- PR #202 (2026-10-17) `fix(roleplay): retry failed Agents and keep the finished reply`
- PR #203 (2026-10-17) `fix(i18n): stop collecting header names as captions`
- PR #204 (2026-10-17) `fix(images): clarify image choices and make controls translatable`
- PR #205 (2026-10-17) `fix(images): make image review and change history clear and translatable`
- PR #206 (2026-10-17) `perf(roleplay): smooth server-owned reply streaming`
- PR #207 (2026-10-17) `fix(models): show complete provider model lists`
- PR #208 (2026-10-17) `fix(chat): preserve reading position through companion updates`
- PR #209 (2026-10-17) `perf(generation): start post-reply agents sooner`

## v1.3.4.1

### Highlights
- Reopening a server-run Roleplay reply now restores **Stop** and keeps **Send** blocked until that reply settles. A second message can no longer slip into the same chat while the first reply's Agents are still working.
- If an Agent fails or the saved chat changes after the model finishes, **Recovered reply** keeps a readable copy beside the chat, with **Copy reply**, **Download reply** and **Dismiss**. It survives reopening and server restarts, including completed previews saved by the previous version, without overwriting your edits or paying for the reply again. Download a copy to keep it permanently; clearing job history or its storage limit can remove old copies.
- Finished Agent additions and sequential rewrites now appear while the remaining Agents work. Parallel rewrite alternatives still wait for their combined result. Refreshed the official handbook and assistant help to explain live progress, Stop and recovered replies.

### Merged Staging PRs
- PR #198 (2026-10-16) `fix(roleplay): preserve replies and restore live agent progress`


## v1.3.4

### Highlights
- Added image input choices for Roleplay and Conversation: **Send the image**, **Use a description** or **Show only**, which keeps a picture in the chat without feeding it to new automatic replies. Account and chat choices win over single images, and **Settings → Appearance → Avatar & Chat Styles → Review image input and repairs** is where you sort them out.
- Added image recovery for chats that older connections choke on: preview a compatible copy, save exact copies of embedded images, repair several chats at once, and use **Recovery history** to export the original chat or undo a repair (as long as you haven't edited that chat since).
- Stopping Agents after the main reply has finished now keeps that reply instead of throwing it away, without paying for it again. Coming back to a tab your phone suspended reconnects to the saved reply rather than leaving the preview stuck.
- Server replies now show ticking elapsed seconds with **Message Timer** on, keep the live bubble visible until the saved reply is ready, and restore the original reply when you cancel an unfinished replacement. The `{{dialoguecolors}}` instructions are captured before sending, so they still reach the model after you close the tab or retry a request.
- Dialogue colours show up while a server reply is still being written again, and finished Companion notes appear one by one, marked **Live reply**, instead of waiting for the slowest one.
- Rebuilt the Character Expressions page with clearer image tiles, **All**, **Ready** and **Missing** filters, **Generate missing** and **More image tools**. Personas get their own expression sets, you can pick a persona's expression by hand, and **Export ZIP** saves a whole set.
- Sprite cleanup leaves fewer white fringes, new sprites can be generated on a green or magenta background that's removed automatically, and there are two optional local models: AI background removal and a 2x or 4x anime enlarger. Both start off, and I'd export your set before using **Redo cleanup**.
- Expression portraits are bigger on phones and **Show expressions in phone chat** puts them above messages in every Roleplay chat style, including ones that hide avatars. Ripple keeps its side portrait.
- **Compact Input Area** works on phones again, so you can pick a single-row composer or a full-width message box above the buttons.
- **Fix trackers** now checks its output against the rules that actually display the tracker, so a block that closes its tags but still shows as raw text counts as a failed repair and your previous tracker stays.
- Added 40 dark, light and animated Regex Agent Themes with a **Browse themes** gallery (filters, **Previous**, **Next**, **Surprise me**), plus eight more Termeownal palettes, and its checkboxes and radio buttons stay round.
- Added ready-made Quick Reply sets (**Story controls**, **Reply directions**, **Writing helpers**, **Ask privately**) and **Make a quick reply** for building your own buttons, and refreshed the official handbook and assistant product help for this release.
- Fixed a Conversation schedule editor focus race that could ignore Escape just after opening.

### Merged Staging PRs
- PR #185 (2026-10-15) `fix(images): preserve chat compatibility and add recovery controls`
- PR #186 (2026-10-15) `fix(agents): keep completed replies when stopping agents`
- PR #187 (2026-10-15) `fix(roleplay): recover replies after tab suspension`
- PR #188 (2026-10-15) `feat(expressions): add persona sets, exports and cleaner sprites`
- PR #189 (2026-10-15) `fix(composer): restore the compact input toggle on phones`
- PR #190 (2026-10-16) `fix(trackers): validate repair output against display regexes`
- PR #191 (2026-10-16) `fix(roleplay): restore live colours and companion progress`
- PR #192 (2026-10-16) `feat(expressions): rebuild the expressions page and enlarge phone portraits`
- PR #193 (2026-10-16) `feat(regex-agent-themes): add 40 themes and an easier theme gallery`
- PR #194 (2026-10-16) `feat(termeownal): add eight more palettes and keep toggles round`
- PR #195 (2026-10-16) `feat(quick-reply): ready-made sets, a builder and a clearer panel`
- PR #197 (2026-10-16) `fix(roleplay): preserve live timers, replies and dialogue colours`

## v1.3.3

### Highlights
- Placed the bundled tools directly inside **Workspace**, **Fine-tuning**, **Characters & Lore**, **Appearance** and **Troubleshooting** in the sidebar instead of a separate **Included tools** list. Switched-off tools show an **Off** pill and open **Manage extensions**, **Chat Completion Tabs** can be switched on and off straight from the sidebar, and **Preset Tools** and **Chat Completion Tabs** open their settings directly without an inner drawer.
- Added **Don't color a Narrator card**, a **Not characters** list and **Clean messages** to **Dialogue Colors**. Scenario cards and titled names marked as not characters leave the speaker list and stay in the normal text colour; **Clean messages** strips `[COLORS: ...]` lines and optional colour tags from character messages and swipes with a one-click undo toast.
- Added **Low-memory mode** under **Settings → System & Device → Memory and performance**, with automatic detection on low-RAM phones and browsers, a 25-message rendering window for Roleplay and Conversation, and **Use automatic recommendations** when you want to reset manual overrides. Conversation now renders a bounded window of recent messages, keeps your reading position when loading older history, and requests phone-sized portraits on phones.
- Roleplay replies and post-reply Agents now start and finish while the browser tab is hidden or in the background. A finished server-run reply now joins the chat in place instead of redrawing every message, so long chats no longer freeze or go blank when it lands, and a hidden tab pauses the live preview to save battery. Mewmory keeps background memory work going when after-reply Agents rewrite a reply and keeps new chats enabled when the first reply races setup.
- Made start-up and background work much lighter: Mewmory's background scans skip chats that haven't changed instead of re-reading every enabled story every 15 seconds, start-up no longer uploads settings the server already has, Dialogue Colors stops recolouring and saving on every start, and phones load phone-sized pictures for recent chats and the persona button. The Android app now lets the phone sleep while its server is idle.
- Director's Commentary is now a neutral, sceptical critic that calls out what's ridiculous and says when a scene falls flat, rather than enjoying everything. With both switched on, Continuity Corrector reads the Continuity Companion's latest note, and the Companion's card opens with what the Corrector already fixed.
- Fixed `[object Object]` in the Character Expressions delete confirmation, miracle certificates that left out a citation showing as raw text, half-hidden Echo name plates after jumping through a chat, and the sign-in page asking for the language list twice.
- Card scripts now sandbox only the interactive widget a script drives instead of replacing surrounding message prose, and slash commands inside the sandbox no longer double quotation marks.
- Polished the character library, grid cards, import panel and Persona workspace, restyled BotSearcher and World Info Lab controls, added an **Open keyboard when a chat opens** setting, and opened Scratchpad's image prompt review straight from **Generate image**.
- Translated the sign-in page, server error pages and composed error messages into German, Italian and Portuguese, and refreshed the official handbook and assistant product help for this release.

### Merged Staging PRs
- PR #160 (2026-10-14) `fix(i18n): translate error pages and improve language selection`
- PR #161 (2026-10-13) `fix(i18n): translate composed error messages`
- PR #162 (2026-10-13) `fix(i18n): translate the rewritten error messages into Portuguese`
- PR #163 (2026-10-13) `fix(i18n): translate the rewritten error messages into Italian`
- PR #164 (2026-10-13) `fix(i18n): translate the rewritten error messages into German`
- PR #170 (2026-10-14) `fix(agents): update the companion lock cue in place`
- PR #172 (2026-10-14) `fix(connection-manager): keep saved details readable in narrow panes`
- PR #182 (2026-10-14) `fix(agents): let the shared agent editor scroll on desktop`

## v1.3.2

### Highlights
- Added General Scratchpad from Home, with its own account-wide sessions and no hidden chat context.
- Scratchpad can propose images through Quick Image Gen and review a new portrait before saving it to the exact shared card. Generated pictures survive closing the page; the previous portrait is preserved separately.
- Added saved browser, server and Android crash reports, with readable recovery notices and individual copy/share actions. Nothing is uploaded automatically. Recent activity helps explain what was happening; it doesn't prove what caused a crash.
- Isolated interactive card scripts and tightened their allowed slash commands. Browsers without direct-connection blocking require an explicit choice for each card; older Android wrappers need an update.
- Manual after-reply Agents now run one at a time, separately from Companions. Knowledge Guard reads active lore, the Author's Note and saved Secrets Tracker values; saved tracker context also reaches before-reply and server-owned helpers.
- Put version numbers beside Agent names, kept phone Stop controls readable and left the prompt list open. Preset section locks now fill their row's height.
- Fixed Meower saves on Windows and refreshed the handbook and assistant help for this release.

### Merged Staging PRs
- PR #156 (2026-10-13) `fix(meower): make Windows saves work`

## v1.3.1

### Highlights

- Added Continuity Corrector, an optional after-reply Agent that checks scene facts against recent messages, trackers, lore and prepared memory. Proofreader and Friction Keeper have clearer instructions for preserving tracker blocks.
- Moved **Fix trackers** beside **Agents On/Off**, with a separate repair connection, ordered fallbacks and a configurable time limit. Companion notes and Agent changes now show the model used for their results.
- Added **Pinned prompts** beside the desktop Roleplay chat. Pin frequently used prompt switches from the preset's prompt list; each preset keeps its own pins.
- Added in-app Android updates through **Server → Updates & Restart → Update APK**, with update notices and checks before Android opens the installer.
- Shared Scratchpad sessions across a character's chats and a group's chats. Conversation keeps separate lists for each persona, and selected messages and proposed edits stay tied to their original chat.
- Added **Entry tools → Vectorize all** for lorebooks and **Add all** for Meower's cast, with controls for constant lore entries and an undo option for invitations.
- Fixed Roleplay preview scrolling and streaming, Hush and Ripple layouts, accent colours on controls and character tags, scrolling in the new-connection dialog, and returning to chat after closing workspace pages.
- Reworded errors and notices to explain what happened and what to do next. Updated the official handbook and the assistants' product reference for this release.

### Merged Staging PRs
- PR #132 (2026-10-12) `feat(meower): add an add-all character selection button`
- PR #133 (2026-10-12) `feat(android): add GitHub APK updates and update notices`
- PR #134 (2026-10-12) `fix(roleplay): stabilise preview scrolling and streaming`
- PR #135 (2026-10-12) `fix(scratchpad): share sessions across character chats`
- PR #136 (2026-10-12) `fix(ui): keep buttons accent-aware across shell styles`
- PR #137 (2026-10-12) `fix(chats): correct the Hush reading layout and controls`
- PR #138 (2026-10-12) `fix(errors): rewrite error messages and toasts in plain language`
- PR #143 (2026-10-12) `fix(chats): correct the Ripple reading layout and controls`
- PR #144 (2026-10-12) `fix(motion): show the chat behind a page while it closes`

## v1.3.0

### Highlights

- Scratchpad can now talk with your own assistants as well as Miso, Taro and Nori. Copy one from a character card or write one from scratch, keep up to 24 in your library, and seat up to three at a round table. Random picks who answers, global user instructions apply across every Scratchpad in your account, the included assistants have stronger personalities, automatic cleanup is shared across chats, the story's character cards are now shared in full instead of three fields cut at 8,000 characters, and a new Current preset option shares the Roleplay preset as its own section, listing every module in order and whether it is on or off.
- Restyled Conversation as a messenger, with replies that stream in as they are written and live token counts on messages.
- Page, chat and swipe motion now follows what you tapped, Safari slides start from the first frame and missing animations are filled in. Reduced-motion settings remain respected.
- Added cat pairs, Windows 98 pixel coats and dark backgrounds, and the bottom bar width no longer follows the page width.
- Cut the freeze after opening a long chat, bounded browser caches and shared server tokenisers between requests.
- Server-built Roleplay prompts now enforce macro boundaries and save prompt variables, so browser-only Macro Enhanced macros no longer run there. Transferred-data repair no longer stops at a single bad file.
- Added a World Info Lab shortcut to Lorebooks, kept auto-closing notices up for at least 5 seconds, and fixed the Whisper reading layout, Guided Generations previews, Agents recovery checks after a chat change and dialogue colour deletion.
- Refreshed the README screenshots and added Scratchpad to them, updated the [official handbook](https://platberlitz.github.io/neconyan-docs/) for these changes and refreshed the assistants' app-help reference.

### Merged Staging PRs
- PR #107 (2026-10-10) `fix(chats): correct the Whisper reading layout and controls`
- PR #108 (2026-10-10) `fix(dialogue-colors): allow deletion after background saves`
- PR #109 (2026-10-10) `fix(scratchpad): refresh assistants and improve reply controls`
- PR #110 (2026-10-10) `feat(chat): add live token counts and conversation streaming`
- PR #111 (2026-10-10) `fix(ui): smooth iOS motion and fill in missing animations`
- PR #112 (2026-10-10) `fix(toasts): keep auto-closing toasts up for at least 5 seconds`
- PR #113 (2026-10-10) `feat(scratchpad): add global user instructions`
- PR #114 (2026-10-10) `fix(motion): start slides from the first frame on Safari`
- PR #115 (2026-10-10) `feat(lorebooks): add a World Info Lab shortcut`
- PR #116 (2026-10-10) `feat(scratchpad): strengthen personalities and add random replies`
- PR #117 (2026-10-10) `feat(conversation): restyle Conversation as a messenger`
- PR #118 (2026-10-11) `fix(guided-generations): keep guides and live previews intact`
- PR #119 (2026-10-11) `feat(motion): make page, chat and swipe motion follow what you tapped`
- PR #120 (2026-10-11) `perf(chat): cut the freeze after opening a chat`
- PR #121 (2026-10-11) `fix(ui): decouple the bottom bar width from the page width`
- PR #122 (2026-10-11) `fix(roleplay): stop single files blocking transferred-data repair`
- PR #123 (2026-10-11) `fix(roleplay): enforce macro boundaries and save prompt variables`
- PR #124 (2026-10-11) `fix(agents): stop recovery checks re-clearing after a chat change`
- PR #125 (2026-10-11) `feat(art): add cat pairs, pixel coats and dark backgrounds`
- PR #126 (2026-10-11) `feat(scratchpad): add custom and character-card assistants`
- PR #127 (2026-10-11) `perf(tokens): bound browser caches and share server tokenisers`
- PR #128 (2026-10-11) `fix(scratchpad): share automatic cleanup across chats`
- PR #129 (2026-10-11) `fix(scratchpad): share every part of the character card in full`
- PR #131 (2026-10-11) `feat(scratchpad): share the current preset as its own section`

## v1.2.5

### Highlights

- Reorganised Agents around Manage agents and Connections & defaults, with Quick settings on each card, shared edits for selected Agents, and Batch & connect for Companions.
- Added Character Authenticity Checker, an initially disabled reply rewriter that preserves story-earned character growth. Rewriters can read up to 30 recent messages, and Agent prompts can include prepared Mewmory context and group cards.
- Scratchpad can propose new character cards for review, including from a notebook discussion. Change reviews highlight additions and removals, and saving a reviewed character creates it only once.
- Character Expressions supports separate sets for people sharing a card, automatic selection from named speakers, custom expression lists, search and image filters, and improved sheet cropping and background cleanup.
- Slash-command scripts run during replies, can check, wait for or stop generation, and preserve composer drafts when requesting a reply.
- Rebuilt Formatting into task-based sections, kept Connections status compact and made Companion actions easier to reach on phones.
- Improved Echo's reading layout, fixed the Bubbles lower edge and Flat assistant artwork, added per-side sleeping-cat choices and a dark Windows XP Olive theme, and removed drawer animation stalls. Reduced-motion settings remain respected.
- Refreshed German, Italian and Portuguese interface translations. JannyAI imports now identify cards whose creators have disabled proxy access, and compatible streamed tool calls accept repeated tool names.
- Fixed Android exports started from detached download links and expanded the native runtime checks in the test suite.
- Updated the [official handbook](https://platberlitz.github.io/neconyan-docs/) for these controls and checked the assistants' refreshed app-help reference.

### Merged Staging PRs
- PR #83 (2026-10-09) `fix(chats): keep the Bubbles lower edge behind the toolbar`
- PR #93 (2026-10-09) `fix(connections): keep status compact and use native controls`
- PR #96 (2026-10-09) `feat(agents): make the Agents page easier to follow`
- PR #99 (2026-10-09) `fix(stscript): preserve drafts and run commands during replies`
- PR #100 (2026-10-09) `feat(expressions): expand expression sets and improve cleanup`
- PR #103 (2026-10-10) `fix(ui): unify drawer motion and remove animation stalls`

## v1.2.4.2

Android fix for [#80](https://github.com/platberlitz/Neconyan/issues/80). The crash record from 1.2.4.1 showed where the server died: inside `Intl.Segmenter`, the JavaScript word splitter that Mewmory's memory search uses. That's why the long chat, which has Mewmory switched on, crashed on every send or regenerate and a fresh chat without Mewmory didn't.

### Highlights

- The Node runtime inside the APK only carried English-only ICU data (the language rules behind word splitting, sorting and similar), without word-break rules. Splitting words then crashed the whole server instead of raising an error. The APK now ships the official full ICU 78.3 data file, pinned by checksum, and the server loads it at start.
- Memory search also splits words with a plain Unicode pattern on any Node runtime that lacks that data, so it can't reach the crash again.
- The packaged-APK check now splits words inside the installed runtime. The same check on the published 1.2.4.1 APK reproduces the crash, so the check proves the fix rather than just passing.
- Saved chats, memories and settings aren't changed. Updated the [official handbook](https://platberlitz.github.io/neconyan-docs/start/android/) and the assistants' app-help reference.

## v1.2.4.1

Diagnostic Android hotfix for [#80](https://github.com/platberlitz/Neconyan/issues/80). After 1.2.4 the reporter's existing chat still restarted the server on send or regenerate, and the copied details only said `signal 11` with no record of where the crash happened.

### Highlights

- The Android server now leaves segmentation faults to Android's crash dumper instead of Node's WebAssembly trap handler, so a native crash produces a real crash record (a tombstone) rather than ending silently as `signal 11`. WebAssembly keeps working with explicit bounds checks.
- The app decodes that crash record after the restart: signal, fault address, the crashing thread, a backtrace with library names and offsets, and the last log lines. **Copy details for a bug report** includes it, together with the native stack size.
- The server keeps a short trace of the most recent requests on Android, so the copied details name the request that was in flight when the server died. The trace from the previous start is kept across the restart.
- Hotfix versions now use four parts (`1.2.4.1`), and the Android version code accounts for the fourth part.
- The packaged-APK check now crashes the server with a real segmentation fault and expects the decoded crash record and the request trace to survive. Updated the [official handbook](https://platberlitz.github.io/neconyan-docs/start/android/) and the assistants' app-help reference. Confirmation on the affected Samsung is still needed.

## v1.2.4

Follow-up Android hotfix for [#80](https://github.com/platberlitz/Neconyan/issues/80). The recovery in 1.2.3 helped the app reopen, but the reporter still saw native crashes when sending or regenerating in an existing chat.

### Highlights

- The Android server now runs on its own native thread with an explicit 8 MiB stack, the memory used for active function calls. It no longer depends on the default Java thread leaving enough space for Node and the tokenisers. Saved chats aren't changed.
- Copied bug reports include the native stack size. A signal-11 crash alone doesn't establish damaged chat data or an out-of-memory failure.
- Added packaged-APK checks for a 1,600-message context, long-input token counting, streamed and non-streamed replies against a test provider, and recoverable JavaScript and WebAssembly errors.
- Updated the [official handbook](https://platberlitz.github.io/neconyan-docs/start/android/) and assistants' app-help reference. Confirmation on the affected Samsung is still needed.

## v1.2.3

Android hotfix for [#80](https://github.com/platberlitz/Neconyan/issues/80), where the app stopped opening and showed `ERR_CONNECTION_RESET` or `kill failed: ESRCH`.

### Highlights

- The Android app notices when its local server stops while starting, instead of waiting five minutes and showing an error. It restarts the server once in **safe mode**, which pauses background Mewmory updates, automatic Conversation messages and interrupted tasks until you retry them. The next start is normal.
- If the server still can't start, a recovery screen offers **Try again**, **Save a backup of my data**, **Copy details for a bug report** and **Close Neconyan**. The backup is a ZIP of your account folder, saved without the server, and **Import Backup ZIP** accepts it in another installation. Saved API keys are only included if you choose to.
- Page load failures reconnect to the workspace instead of showing the WebView error page.
- The server's memory limit now scales with the phone's memory, from 512 MB up to 2 GB, instead of a fixed 512 MB. The previous server log is kept for bug reports.
- Updated the [official handbook](https://platberlitz.github.io/neconyan-docs/start/android/) and the assistants' app-help reference.

## v1.2.2

### Highlights

- The swipe picker shows each version as a card you can read, copy, branch from or delete. Open it from the swipe counter on desktop or with a long press on phones.
- Added **Desktop response controls** to place the swipe arrows and counter inside the bubble or below it on wide screens.
- Added **Guided Regenerate**, which replaces the latest reply using the composer text as direction. Input History now opens a searchable picker that replaces your draft.
- Reply passes set to **Run together** now run at the same time on the original reply. Differing rewrites are combined with one extra request.
- Added the **NSFW Enhancer** rewriter, off by default, and **Keep the original when an Agent refuses**, on by default. Companions can choose **Where kept notes go**.
- Mewmory can hide old messages past a token limit and turn itself on in every new chat. Its Automatic memory switches now save as soon as you change them.
- Long chats no longer fail the server World Info scan, and the Labs open saved chats up to 64 MiB.
- JannyAI link imports name the real reason they fail. A different ZIP starts its own saved upload, and expired security tokens refresh once before retrying.
- Termux recovery continues its saved data folder, keeps the phone awake during startup and switches to a file-time compatibility mode when the phone needs it.
- Updated the [official handbook](https://platberlitz.github.io/neconyan-docs/) and the assistants' app-help reference.

### Merged Staging PRs
- PR #66 (2026-10-08) `feat: add Desktop swipe button customization controls`
- PR #67 (2026-10-08) `fix(tools): open tool pages in translated interfaces`
- PR #68 (2026-10-08) `fix(import): recover replacement zips and stale security tokens`
- PR #69 (2026-10-08) `fix(chat): keep desktop response controls clear of the bottom toolbar`
- PR #70 (2026-10-08) `fix(agents): run parallel reply passes concurrently`
- PR #71 (2026-10-08) `feat(guided-generations): add guided regenerate`
- PR #72 (2026-10-08) `fix(input-history): use a readable native picker`
- PR #73 (2026-10-08) `feat(agents): add NSFW Enhancer and keep replies when an agent refuses`
- PR #75 (2026-10-08) `feat(agents): let companions choose where kept notes go`
- PR #76 (2026-10-08) `fix(chats-styles): align document content, cats and swipe controls`
- PR #78 (2026-10-08) `feat(chat): rework the swipe picker as Neconyan cards`

## v1.2.1

### Highlights

- Search saved chats, notes, character definitions, personas and lorebook entries across your account, alongside pages and settings. Search tolerates small spelling mistakes and doesn't call a model.
- Added Dialogue Humaniser and six focused reply rewriters alongside Proofreader. Five short pre-generation note helpers are also installed by default. They start disabled; enable only the ones you need because each model-based helper adds a request.
- Reply rewriters run in order while append agents can run together. Appended blocks survive rewriting, with duplicate blocks and copied reply text cleaned up.
- Added explicit **Import as new instance** for chats from another installation. It creates a separate character instance and history. Android can select JSONL chat files, and saved ZIP imports recheck their retained upload after reinstalling.
- Reorganised Chat & Writing and Visual Toggles, added movable-panel layouts, compacted the character editor and moved Tour buttons beside page headings.
- Fixed additional lorebook selection on phones, stale Time Machine restores, Scratchpad context refresh, tracker formatting and mobile reply start delays.
- Opening Scratchpad from a note now waits for an autosave already in progress instead of rejecting the sharing request.
- Updated the [official handbook](https://platberlitz.github.io/neconyan-docs/) and the assistants' app-help reference.

### Merged Staging PRs
- PR #43 (2026-10-07) `fix(scratchpad): refresh Context when shared notes change`
- PR #44 (2026-10-07) `fix(dialogue-colors): stop wasted verification requests and fix audit bugs`
- PR #45 (2026-10-07) `fix(scratchpad): keep the default prompt from duplicating Notebook rules`
- PR #46 (2026-10-07) `fix(quick-image-gen): retain cancellation during queued image downloads`
- PR #47 (2026-10-07) `fix(time-machine): prevent lost edits and repair snapshot capture`
- PR #48 (2026-10-07) `feat(tour): shrink the Tour chip so collapsed page blurbs stay one line`
- PR #49 (2026-10-07) `fix: show names people wrote as written instead of translating them`
- PR #50 (2026-10-07) `feat(characters): compact the character editor`
- PR #51 (2026-10-07) `fix(agents): keep tracker repair labels still while loading`
- PR #52 (2026-10-07) `feat(agents): clean up tracker companion replies automatically`
- PR #53 (2026-10-07) `fix(trackers): strip copied MANDATORY markers from tracker notes`
- PR #54 (2026-10-07) `fix(chat): start mobile replies without waiting for a redraw`
- PR #56 (2026-10-07) `feat(settings): group visual toggles with plain descriptions`
- PR #57 (2026-10-07) `feat(agents): add six default reply rewrite agents`
- PR #58 (2026-10-07) `feat(agents): add five fast pre-generation note templates`
- PR #59 (2026-10-07) `docs: point help links to the official neconyan handbook`
- PR #60 (2026-10-07) `feat(import): add explicit adoption as a new instance`
- PR #61 (2026-10-07) `feat(settings): rebuild chat & writing settings and add MovingUI presets`
- PR #62 (2026-10-07) `fix(import): keep jsonl chats selectable on android`
- PR #63 (2026-10-07) `fix(lorebooks): enable the additional books picker on mobile`
- PR #64 (2026-10-07) `fix(import): recheck retained zip uploads after reinstall`
- PR #65 (2026-10-07) `fix(ui): place tours beside headings and tighten page spacing`

## v1.2.0

### Merged Staging PRs
- PR #28 (2026-10-06) `fix(notes): highlight the picked template and add a Delete button`
- PR #29 (2026-10-06) `fix: phone menu no longer sends you back to Home`
- PR #30 (2026-10-06) `feat: connect scratchpad to notebook and preserve sessions on chat rename`
- PR #31 (2026-10-06) `fix: load the chat archive on large libraries`
- PR #32 (2026-10-06) `fix: add Portuguese entries for many controls that still showed English`
- PR #37 (2026-10-06) `feat(personas): rebuild the Persona page and load its styles first`
- PR #41 (2026-10-07) `fix: let Tab accept a Notebook link suggestion on list lines`
- PR #42 (2026-10-07) `docs: say which notebook details Scratchpad sends`

## v1.1.1

### Merged Staging PRs
- PR #13 (2026-10-05) `fix: review and improve the Portuguese translation and fill selected gaps`
- PR #15 (2026-10-05) `feat: add exact chat links and account-wide launch resume`
- PR #16 (2026-10-05) `chore: refresh the English interface catalogue`
- PR #17 (2026-10-05) `fix: stop refusing saved chats over extension message fields`
- PR #18 (2026-10-05) `fix: show the Notes canvas and property-table warnings that never appeared`
- PR #19 (2026-10-05) `fix: keep preset names untranslated so selecting, renaming and deleting presets works in every language`
- PR #20 (2026-10-05) `feat: add Scratchpad, a side chat for planning stories with Miso, Taro and Nori`
- PR #21 (2026-10-05) `fix: allow empty main prompt placeholders`
- PR #22 (2026-10-05) `fix: stop the run-time localiser translating user text and finished translations`
- PR #23 (2026-10-05) `fix: keep dismissed tour invitations closed after reload`
- PR #24 (2026-10-05) `fix: slim the bottom chat bar on phone and desktop`
- PR #25 (2026-10-05) `feat: the assistants can make agents for you`
- PR #26 (2026-10-05) `feat: fit more character cards on screen in the phone list`
- PR #27 (2026-10-05) `feat: add an AMOLED black theme`

## v1.1.0

### Merged Staging PRs
- PR #4 (2026-10-02) `fix: italian translation`
- PR #5 (2026-10-02) `feat: add Windows 98, Windows Aero and Windows Aero Light themes`
- PR #6 (2026-10-02) `fix: log the Roleplay workflow routing decision and stream finish reason`
- PR #7 (2026-10-02) `fix: use the configured reply length for Roleplay workflow generations`
- PR #8 (2026-10-02) `fix: coerce numeric chat settings so a quoted context size cannot block the Roleplay workflow`
- PR #10 (2026-10-03) `feat: add Notes notebooks with assistant edits and linked lore`
- PR #11 (2026-10-04) `fix: correct three runtime localisation faults in the settings screens`
- PR #12 (2026-10-04) `fix: build accessibility labels and import counts so translations can replace them`

## v1.0.6

### Merged Staging PRs
- PR #2 (2026-09-30) `fix: improve german translation quality`
