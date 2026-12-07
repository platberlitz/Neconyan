// Macro expansion is synchronous. Keep the draft view only for that expansion,
// including nested macros, without ever changing the live chat or its messages.
let view;

export function withPromptChat(messages, expand) {
    const previous = view;
    view = messages;
    try {
        return expand();
    } finally {
        view = previous;
    }
}

export function promptChatOr(live) {
    return view ?? live;
}
