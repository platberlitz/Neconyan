# Neconyan's included tools

For usage questions, start with [Included tools in the official handbook](https://platberlitz.github.io/neconyan-docs/helpers/tools/). Original project credits are listed below.

Meownuscript, Meower and the tools below ship with Neconyan. Open **Extensions → Manage extensions** to see their versions, authors and licences, or to turn a feature off. Their code updates with Neconyan. Custom extensions can still be installed and managed separately.

## Find the right paw for the job

- **Meownuscript** (formerly Story Mode) writes a chat as one continuous manuscript. Choose it from the modes on Home or in the sidebar, then start a new story, continue a saved one or turn the open chat into a story. The chat stays a story when you switch modes, until you press **Stop treating this chat as a story** in its settings.
- **Meower** gives your cast a private social timeline. Open it from Characters or its chat shortcut. Timeline Settings manages the cast, personas and posts.
- **BotSearcher** helps find and import character cards from Characters. Its storage service is included. JannyAI browser support is optional and reports whether a local browser is available.
- **Dialogue Colors**, **Prompt Tags**, **Macro Enhanced**, **Deep Swipe**, and **Regex Agent Themes** keep their controls in chat, Agents or Extensions, where their work happens.
- **Preset Tools** and **Chat Completion Tabs** assist with model and prompt setup. **Prompting Lab**, **World Info Lab**, and **Lorebook Distiller** support character, prompt and lorebook work.
- **Chat Archive** and **Card & Lorebook Time Machine** keep their chat, card and lorebook recovery controls. **Debugger** is a diagnostic tool, on by default; it can be turned off in Extensions.
- The **Litterbox** holds what you delete until its timer runs out, so you can restore it with its links. Time Machine holds older versions of characters, lorebooks and presets you still have. Notes keep their own Trash in Notebooks.
- **Termeownal UI** is optional. Enable it in Manage extensions, then use its own settings switch. Its pixel kitty follows the selected palette, and becomes a pixel person while cats are hidden; its settings have their own Hide cats switch, and its commands open Neconyan's Home and chat modes. New settings inherit Neconyan's current palette; saved palettes remain yours. Turning it off restores the ordinary workspace.

Meower and Meownuscript switch views without clearing the chat draft. Generated Neconyan cat artwork appears in their controls and empty states. Dark mode keeps its black sidebar, and light mode keeps light content surfaces.

## Catelier

Catelier is part of the Characters workspace rather than an extension. **Writing instructions** and **Image prompt guidelines** are shared across your Catelier drafts. **Review & save** and JSON export write a version 3 character card (CCv3), including the portable lorebook when one is embedded.

## Saved data and compatibility

The included BotSearcher and Meower services load with Neconyan even when optional server plugins are disabled. An older installed server copy cannot replace them or load alongside them.

Imported extension folders whose names match an included feature are retained as inactive copies. The import report identifies those copies separately from custom extensions that become active after a reload. Existing enable/disable choices and legacy settings keys remain compatible.

Meower imports existing saved timelines on its first private save, leaves the original imported bytes in place, and keeps the preceding saved version. Conflicting saves are rejected so another device's changes can be recovered before retrying.

## Sources and credits

These are the source revisions used for the native integration. Neconyan adds local branding, layout, lifecycle and private-storage changes. Original authors and licence metadata remain in the manifests; shipped licence files remain beside their code.

| Tool | Version | Author | Licence metadata | Source revision |
| --- | --- | --- | --- | --- |
| Preset Tools | 1.5.4 | Neconyan | Not declared in source metadata | [5a6d0733](https://github.com/SillyBunnyTeam/SillyBunny/tree/5a6d0733fddbfde6dc55b9e81d804d824b7a61ba) |
| Chat Completion Tabs | 1.0.0 | Rivelle | Not declared in source metadata | [5a6d0733](https://github.com/SillyBunnyTeam/SillyBunny/tree/5a6d0733fddbfde6dc55b9e81d804d824b7a61ba) |
| Dialogue Colors | 6.1.4 | platberlitz | Not declared in source metadata | [78b03c48](https://github.com/platberlitz/sillytavern-character-colors/tree/78b03c48fa7d638b49693260f49a2be2ab4fc6cf) |
| Termeownal UI | 2.5.0 | platberlitz | AGPL-3.0 | [16d1540c](https://github.com/SillyBunnyTeam/SillyBunny-Terminal-UI/tree/16d1540c6b88d97a9519725d89b04e1f7164bd1a) |
| BotSearcher | 0.9.0 | platberlitz | AGPL-3.0 | [2e175ff4](https://github.com/SillyBunnyTeam/SillyBunny-BotSearcher/tree/2e175ff439f884fc0bb662ff9930212237053780) |
| Prompt Tags | 1.0.0 | platberlitz | MIT | [20a0ef20](https://github.com/platberlitz/SillyBunny-PromptTags/tree/20a0ef20c4ed9d2c81a5e4a893501462a6f39183) |
| Regex Agent Themes | 1.0.1 | platberlitz | AGPL-3.0 | [3c8e708f](https://github.com/SillyBunnyTeam/SillyBunny-Regex-Agent-Themes/tree/3c8e708f8c86e77a92f23526c738e87c82df98c9) |
| Macro Enhanced | 0.3.0 | platberlitz | Not declared in source metadata | [1b56c631](https://github.com/SillyBunnyTeam/SillyBunny-MacroEnhanced/tree/1b56c631a1d3f5f2c3548f0189f7f72a299c4f68) |
| World Info Lab | 0.3.0 | NeconyanTeam | AGPL-3.0 | [dd71ab5f](https://github.com/SillyBunnyTeam/SillyBunny-WorldInfo-Lab/tree/dd71ab5fdc5aabb56ad88e0a836c52f7f9a5c3eb) |
| Prompting Lab | 0.3.0 | NeconyanTeam | AGPL-3.0 | [a2754760](https://github.com/SillyBunnyTeam/SillyBunny-Prompting-Lab/tree/a27547601af7fe2b07f77af6ddea72c89062f47f) |
| Debugger | 0.1.1 | platberlitz | Not declared in source metadata | [e85bc651](https://github.com/platberlitz/SillyBunny-Debugger/tree/e85bc651d2ef5e061943e8292884a0f6c12509ae) |
| Chat Archive | 0.4.0 | platberlitz | AGPL-3.0 | [a1d0fa75](https://github.com/platberlitz/SillyBunny-Chats-Archive/tree/a1d0fa757f64ff9cebeda63c6539ae7c6c89e27d) |
| Lorebook Distiller | 0.1.0 | platberlitz | AGPL-3.0 | [237ea54d](https://github.com/platberlitz/SillyBunny-Lorebook-Distiller/tree/237ea54d6f94e731d4b918f9c445e1b78fa2dcf6) |
| Card & Lorebook Time Machine | 0.2.2 | platberlitz | AGPL-3.0 | [b9ec088a](https://github.com/SillyBunnyTeam/SillyBunny-Time-Machine/tree/b9ec088a76480f014fc01e5cc9f78d36d897fc86) |
| Deep Swipe | 1.5.5-sb1 | Rurijian | Not declared in source metadata | [16d4bd5b](https://github.com/SillyBunnyTeam/SillyBunny-Deep-Swipe/tree/16d4bd5b9a9f1c7e128166e3338f3f248c258b78) |
| Meownuscript | 0.4.0 | platberlitz | AGPL-3.0 | [0a61c14b](https://github.com/platberlitz/SillyBunny-Story-Mode/tree/0a61c14ba0673f80e042c68dfb9b2dadf3d8ced9) |
| Meower | 0.4.0 | platberlitz | AGPL-3.0 | [e7374c14](https://github.com/platberlitz/SillyBunny-Hopper/tree/e7374c14a8cb1c87712c93f65666058fd4efa076) |

Quick Image Gen was already included and remains available alongside these tools.
