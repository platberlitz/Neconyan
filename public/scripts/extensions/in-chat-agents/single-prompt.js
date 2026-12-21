/** Preserve Agent order, including when non-adjacent Agents share a connection. */
export function groupByRequest(agents, keyFor) {
    const groups = new Map();
    for (const agent of agents) {
        const key = keyFor(agent);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(agent);
    }
    return [...groups.values()];
}

/** One shared request per route, scoped to a single pass. Each Agent still owns its progress and result. */
export function postPromptBatches(agents, keyFor, isAppend) {
    const batches = new Map();
    for (const group of groupByRequest(agents, keyFor)) {
        if (group.length < 2) continue;
        const keys = new Map(group.map((agent, i) => [agent, isAppend(agent) ? `append-${i + 1}` : 'reply']));
        const sections = [...new Set(keys.values())];
        let request;
        const batch = {
            agents: group,
            async run(agent, send, field, unwrap) {
                request ??= Promise.resolve().then(send).then(response => ({ response, parts: batch.parse(unwrap(response[field])) }));
                const { response, parts } = await request;
                const incomplete = !parts && !response.lengthLimited && !response.stopped && !response.refused;
                return { ...response, [field]: parts?.get(agent) ?? '',
                    ...(incomplete ? { batchError: 'The model did not return all the requested Agent sections.' } : {}) };
            },
            messages(taskFor, text, assistantName, generationType) {
                const contexts = new Map();
                const tasks = group.map((agent, i) => {
                    const { prompt, recentChat, characterContext } = taskFor(agent);
                    for (const context of [characterContext, recentChat && `<recent_chat>\n${recentChat}\n</recent_chat>`]) {
                        if (!context) continue;
                        if (!contexts.has(context)) contexts.set(context, []);
                        contexts.get(context).push(i + 1);
                    }
                    return `Task ${i + 1}: ${agent.name || agent.id} (${keys.get(agent)})\n${prompt}`;
                });
                const instructions = [
                    'Apply the tasks to the same original text. Each task controls the content of its assigned section. Use the outer markers below even when a task specifies its own format.',
                    sections.includes('reply') && 'Combine all reply edits into one complete rewritten reply. Keep the original verbatim if unchanged.',
                    sections.some(key => key !== 'reply') && 'Each append section contains just its own new content, separate from the reply and other additions.',
                    ...tasks,
                    'Return each section exactly once, with no commentary. Replace ... with its content:',
                    sections.map(key => `<<<${key}>>>\n...\n<<<end:${key}>>>`).join('\n'),
                ];
                return [{ role: 'system', content: instructions.filter(Boolean).join('\n\n') },
                    { role: 'user', content: [`Assistant name: ${assistantName || 'Assistant'}\nGeneration type: ${generationType}`,
                        ...Array.from(contexts, ([context, ids]) => `Read-only context for tasks ${ids.join(', ')}:\n${context}`),
                        `Original text:\n<assistant_response>\n${text}\n</assistant_response>`].join('\n\n') }];
            },
            accepts(output, refused) {
                const parts = batch.parse(output);
                return Boolean(parts) && ![...parts.values()].some(refused);
            },
            // Reject incomplete, nested or duplicated sections before any shared output reaches a message.
            parse(output) {
                const parts = new Map();
                const pattern = /<<<(reply|append-\d+)>>>([\s\S]*?)<<<end:\1>>>/gi;
                for (const match of String(output).matchAll(pattern)) {
                    const key = match[1].toLowerCase();
                    const value = match[2].trim();
                    if (!sections.includes(key) || parts.has(key) || !value || /<<<(?:end:)?(?:reply|append-)/i.test(value)) return null;
                    parts.set(key, value);
                }
                if (parts.size !== sections.length || String(output).replace(pattern, '').trim()) return null;
                return new Map(group.map(agent => [agent, parts.get(keys.get(agent))]));
            },
        };
        for (const agent of group) batches.set(agent, batch);
    }
    return batches;
}

/** Keep the reusable task list ahead of the changing conversation and per-Companion history. */
export function companionBatchContent(tasks, context, boundary, single) {
    const instructions = `[Tasks]\n${tasks.map(task => task.content).join('\n\n')}`;
    const conversation = context || '[Recent conversation]\nConversation context is empty.';
    const notes = tasks.filter(task => task.notes).map(task => `[Previous notes for companion:${task.agentId}]\n${task.notes}`);
    return [...(single ? [instructions, conversation, ...notes] : [conversation, instructions]),
        `Place every result inside its markers now.\n${boundary}`].join('\n\n');
}
