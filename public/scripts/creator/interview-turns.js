// Keep role provenance beside the canonical history sent to the model.
export function appendInterviewExchange(interview, question, speaker, text) {
    const ask = { id: crypto.randomUUID(), speaker: 'Interviewer', text: question };
    interview.turns.push(ask, { id: crypto.randomUUID(), speaker, text });
    (interview.questionIds ??= []).push(ask.id);
}

export function isInterviewQuestion(interview, index) {
    const turns = interview.turns;
    if (turns[index].speaker !== 'Interviewer') return false;
    if (interview.questionIds?.includes(turns[index].id)) return true;
    // Old writers appended question/reply pairs. A lone or ambiguous name stays literal.
    const reply = turns[index + 1];
    return index % 2 === 0 && Boolean(reply) && reply.speaker !== 'Interviewer'
        && !interview.questionIds?.includes(reply.id)
        && !interview.questionIds?.includes(turns[index - 1]?.id);
}
