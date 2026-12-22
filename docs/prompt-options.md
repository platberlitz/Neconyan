# Prompt options

A Chat Completion prompt can hold named pieces of text that are switched on and off one by one. This page describes the stored format, for preset authors.

## The field

`neconyan_options` on a prompt in a preset:

```json
{
  "version": 1,
  "sets": [
    {
      "id": "g3nre0",
      "name": "Genre",
      "pick": "any",
      "options": [
        { "id": "comedy", "name": "Comedy", "text": "Lean into comedy.", "on": true },
        { "id": "romanc", "name": "Romance", "text": "Lean into romance.", "on": false }
      ]
    }
  ]
}
```

- `pick` is `any` (any number on) or `one` (one at most, or none).
- Ids are six lower-case letters or digits and are unique within the prompt.
- A prompt holds up to 24 sets, a set up to 60 options, and a name up to 60 characters.
- `auto` and `frames` are written by Neconyan. They record where the options were placed.

## Placement

In the prompt editor:

- With no placeholder, the switched-on text goes at the end of the prompt.
- `{{options}}` places every set that has no placeholder of its own.
- `{{options::Genre}}` places one set.

Each placeholder can be used once. One may sit inside another macro, such as `{{setvar::style::{{options}}}}`.

### Macros inside macros

Plain option text works inside `{{setvar::...}}` with either macro reader, because Neconyan puts its comments around the whole outer macro, never inside it.

If the option text, or anything else inside the outer macro, contains a macro of its own, such as `{{setvar::style::Write for {{user}}.}}`, keep **New macro engine** switched on in the settings. It is on by default. The older reader ends `{{setvar::...}}` at the first `}`, so it stores a cut-off value and leaves a stray `}}` in the prompt. This applies to any prompt with nested macros, with or without options.

## Beside the chat

On desktop, a prompt pinned to **Pinned prompts** shows its options under its switch. They are the same options as in the prompt list, and phones switch them in the prompt list only.

## What is saved and sent

The prompt's `content` always holds the finished text, with the switched-on pieces between two comment macros:

```text
You are the narrator.{{// nn-options}}
Lean into comedy.{{// /nn-options}}
```

Comment macros produce no text, so the model receives only the switched-on pieces. Text that is switched off is stored in `neconyan_options` and never in `content`.

## Other apps

Apps that do not know the field use `content` as it is, so the pieces that were switched on when the preset was exported are sent. When a preset comes back, Neconyan rebuilds the text between the comments from `neconyan_options`. If the comments were deleted, the options are added at the end again.
