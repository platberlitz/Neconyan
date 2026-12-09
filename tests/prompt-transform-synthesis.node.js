import assert from 'node:assert/strict';
import test from 'node:test';
import {
    addAppendOutputs,
    buildPromptTransformSynthesisMessages,
    cleanAppendOutput,
    composePromptTransformDraft,
    createPromptTransformDraft,
    planPromptTransformStages,
    runOrderedPromptTransformStages,
    runPromptTransformStages,
    unescapeSynthesisQuotes,
} from '../public/scripts/extensions/in-chat-agents/prompt-transform-synthesis.js';

const reply = 'She smiled and poured the tea.\n\n"Sugar?" she asked.';
const join = (left, right) => !left ? right : !right ? left : `${left}\n\n${right}`;
const isAppend = agent => agent.append === true;
const agents = ids => ids.map(id => ({ id, append: id.startsWith('a') }));
const describe = stages => stages.map(stage => `${stage.type}:${stage.agents.map(agent => agent.id).join(',')}`);

for (const parallel of [false, true]) {
    test(`${parallel ? 'parallel' : 'sequential'} progress exposes completed append blocks while another Agent waits`, async () => {
        const progress = [];
        let release;
        const held = new Promise(resolve => { release = resolve; });
        const pending = runPromptTransformStages({
            agents: agents(['a1', 'a2', 'r1']), text: reply, parallel, isAppend,
            onProgress: draft => progress.push(composePromptTransformDraft(draft, join)),
            runAppend: async (group, body, publish) => {
                assert.equal(body, reply);
                const outputs = [{ agent: group[0], text: 'First choices' }];
                publish(outputs);
                await held;
                return { outputs: [...outputs, { agent: group[1], text: 'Second choices' }] };
            },
            runRewrite: async () => ({ text: 'Rewritten reply' }),
        });
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(progress.some(text => text.includes('First choices')));
        assert.ok(progress.every(text => !text.includes('Second choices')));
        release();
        const { draft } = await pending;
        assert.equal(composePromptTransformDraft(draft, join), 'Rewritten reply\n\nFirst choices\n\nSecond choices');
        assert.equal(progress.at(-1), composePromptTransformDraft(draft, join));
    });
}

test('parallel progress never presents an independent rewrite as the combined reply', async () => {
    const progress = [];
    await runPromptTransformStages({ agents: agents(['r1', 'r2', 'a1']), text: reply, parallel: true, isAppend,
        onProgress: draft => progress.push(composePromptTransformDraft(draft, join)),
        runRewrite: async agent => ({ text: `Alternative ${agent.id}` }),
        runAppend: async group => ({ outputs: [{ agent: group[0], text: 'Menu' }] }),
        runSynthesis: async () => ({ text: 'Combined reply' }),
    });
    assert.ok(progress.some(text => text === `${reply}\n\nMenu`));
    assert.ok(progress.every(text => !text.includes('Alternative')));
    assert.equal(progress.at(-1), 'Combined reply\n\nMenu');
});

test('all parallel rewrites start on the original and synthesis waits for every result', async () => {
    const started = [];
    const releases = [];
    let synthesised = false;
    const pending = runPromptTransformStages({
        agents: agents(['r1', 'a1', 'r2']), text: reply, parallel: true, isAppend,
        runRewrite: (agent, body) => {
            started.push([agent.id, body]);
            return new Promise(resolve => releases.push(() => resolve({ text: agent.id })));
        },
        runAppend: async group => ({ outputs: group.map(agent => ({ agent, text: 'Menu' })) }),
        runSynthesis: async (original, rewrites, draft) => {
            synthesised = true;
            assert.equal(original, reply);
            assert.deepEqual(rewrites.map(item => item.text), ['r1', 'r2']);
            assert.deepEqual(draft.after, ['Menu']);
            return { text: 'Combined reply' };
        },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [['r1', reply], ['r2', reply]]);
    releases[1]();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(synthesised, false);
    releases[0]();
    const { draft } = await pending;
    assert.equal(composePromptTransformDraft(draft, join), 'Combined reply\n\nMenu');
});

test('the combining request carries quotes and Dialogue Colors tags exactly as the replies wrote them', () => {
    const coloured = '<font color="#70cfff">"Makima,"</font> she said. <font color="#ff9a3c">"Sit."</font>';
    const [, user] = buildPromptTransformSynthesisMessages(coloured, [
        { agent: { id: 'r1', name: 'Continuity "Corrector"' }, text: coloured.replace('said', 'whispered') },
        { agent: { id: 'r2' }, text: coloured.replace('Sit.', 'Sit down.') },
    ], { before: ['[SCENE|Tea room]'], after: ['<details>"Tracker"</details>'] });
    assert.ok(!user.content.includes('\\'), 'nothing in the request is escaped');
    assert.equal(user.content, [
        `<original>\n${coloured}\n</original>`,
        `<candidate_1>\nAgent: Continuity "Corrector"\n\n${coloured.replace('said', 'whispered')}\n</candidate_1>`,
        `<candidate_2>\nAgent: r2\n\n${coloured.replace('Sit.', 'Sit down.')}\n</candidate_2>`,
        '<before>\n[SCENE|Tea room]\n</before>',
        '<after>\n<details>"Tracker"</details>\n</after>',
    ].join('\n\n'));
});

test('a combined reply that comes back JSON-escaped is saved with plain quotes', async () => {
    const coloured = '<font color="#70cfff">"Makima,"</font> she said.';
    const { draft } = await runPromptTransformStages({
        agents: agents(['r1', 'r2']), text: coloured, parallel: true, isAppend,
        runRewrite: async agent => ({ text: `${coloured} (${agent.id})` }),
        runSynthesis: async () => ({ text: '<font color=\\"#70cfff\\">\\"Makima,\\"</font> she said softly.' }),
    });
    assert.equal(draft.body, '<font color="#70cfff">"Makima,"</font> she said softly.');
});

test('escaped quotes stay when a source reply already used them', () => {
    const escaped = 'The log read {\\"door\\": \\"open\\"}.';
    assert.equal(unescapeSynthesisQuotes(escaped, ['Plain', escaped]), escaped);
    assert.equal(unescapeSynthesisQuotes('He said \\"hi\\".', ['He said "hi".']), 'He said "hi".');
    assert.equal(unescapeSynthesisQuotes('No quotes here.', []), 'No quotes here.');
});

test('run together puts rewrites in order and gathers every append agent into one group', () => {
    const stages = planPromptTransformStages(agents(['a1', 'r1', 'a2', 'r2', 'a3']), { parallel: true, isAppend });
    assert.deepEqual(describe(stages), ['rewrite:r1', 'rewrite:r2', 'append:a1,a2,a3']);
});

test('one at a time follows Order and groups only neighbouring append agents', () => {
    const stages = planPromptTransformStages(agents(['a1', 'r1', 'a2', 'a3', 'r2']), { parallel: false, isAppend });
    assert.deepEqual(describe(stages), ['append:a1', 'rewrite:r1', 'append:a2,a3', 'rewrite:r2']);
});

test('identical rewrites need no synthesis and formatting edits survive', async () => {
    const { draft } = await runPromptTransformStages({
        agents: agents(['r1', 'r2']), text: reply, parallel: true, isAppend,
        runRewrite: async () => ({ text: reply.replace('\n\n', '\n') }),
        runSynthesis: () => assert.fail('Identical results need no paid combining request'),
    });
    assert.equal(draft.body, reply.replace('\n\n', '\n'));
});

test('a failed synthesis cannot publish one of the independent alternatives', async () => {
    await assert.rejects(runPromptTransformStages({
        agents: agents(['r1', 'r2']), text: reply, parallel: true, isAppend,
        runRewrite: async agent => ({ text: agent.id }),
        runSynthesis: async () => ({ text: '' }),
    }), /combined Agent reply was empty/);
});

test('an append output that repeats the reply keeps only its new content', () => {
    assert.equal(cleanAppendOutput(`${reply}\n\n1. Yes\n2. No`, reply), '1. Yes\n2. No');
    assert.equal(cleanAppendOutput(`[SCENE|Tea room]\n${reply.replace('\n\n', '\n')}`, reply), '[SCENE|Tea room]');
    assert.equal(cleanAppendOutput(`<assistant_response>${reply}</assistant_response>\nChoices: a`, reply), 'Choices: a');
});

test('an echoed reply is dropped but passages wait for the finished body', () => {
    assert.equal(cleanAppendOutput(` ${reply.replace(/\s+/g, ' ')} `, reply), '');
    const passage = 'She smiled and poured the tea.';
    assert.equal(cleanAppendOutput(passage, reply), passage);
    const draft = createPromptTransformDraft(reply);
    addAppendOutputs(draft, [{ agent: { id: 'a1' }, text: passage }]);
    assert.equal(composePromptTransformDraft(draft, join), reply);
    assert.equal(cleanAppendOutput('1. Yes', reply), '1. Yes');
    assert.equal(cleanAppendOutput('Hi there, more text', 'Hi'), 'Hi there, more text');
});

test('blocks are deduplicated across agents and placed by the prepend rule', () => {
    const draft = createPromptTransformDraft(reply);
    const isPrepend = (_agent, text) => text.startsWith('[SCENE');
    addAppendOutputs(draft, [
        { agent: { id: 'a1' }, text: '[SCENE|Tea room]' },
        { agent: { id: 'a2' }, text: `${reply}\n\n1. Yes  \n2. No` },
        { agent: { id: 'a3' }, text: '1. Yes\n2. No' },
    ], { isPrepend });
    addAppendOutputs(draft, [{ agent: { id: 'a4' }, text: '[SCENE|Tea room]' }], { isPrepend });
    assert.deepEqual(draft.before, ['[SCENE|Tea room]']);
    assert.deepEqual(draft.after, ['1. Yes  \n2. No']);
    assert.equal(composePromptTransformDraft(draft, join), `[SCENE|Tea room]\n\n${reply}\n\n1. Yes  \n2. No`);
    assert.equal(composePromptTransformDraft(createPromptTransformDraft('  Body  '), join), '  Body  ');
});

test('run together starts append agents on the incoming reply while rewrites edit only the body', async () => {
    const seen = [];
    let releaseRewrite;
    const rewriteHeld = new Promise(resolve => { releaseRewrite = resolve; });
    const result = runPromptTransformStages({
        agents: agents(['a1', 'r1']), text: reply, parallel: true, isAppend,
        runRewrite: async (_agent, body) => {
            seen.push(['rewrite', body]);
            await rewriteHeld;
            return { text: body.toUpperCase() };
        },
        runAppend: async (group, body) => {
            seen.push(['append', body]);
            releaseRewrite();
            return { outputs: group.map(agent => ({ agent, text: `${body}\n\nMenu` })) };
        },
    });
    const { draft, stopped } = await result;
    assert.equal(stopped, false);
    assert.deepEqual(seen, [['rewrite', reply], ['append', reply]]);
    assert.equal(composePromptTransformDraft(draft, join), `${reply.toUpperCase()}\n\nMenu`);
});

test('one at a time gives later append agents the rewritten body and keeps earlier blocks out of rewrites', async () => {
    const rewriteInputs = [];
    const { draft } = await runPromptTransformStages({
        agents: agents(['a1', 'r1', 'a2']), text: 'Plain reply', parallel: false, isAppend,
        runRewrite: async (_agent, body) => {
            rewriteInputs.push(body);
            return { text: 'Rewritten reply' };
        },
        runAppend: async (group, body) => ({ outputs: group.map(agent => ({ agent, text: `${agent.id} for ${body}` })) }),
    });
    assert.deepEqual(rewriteInputs, ['Plain reply']);
    assert.equal(composePromptTransformDraft(draft, join), 'Rewritten reply\n\na1 for Plain reply\n\na2 for Rewritten reply');
});

for (const parallel of [true, false]) {
    test(`${parallel ? 'parallel' : 'sequential'} merging compares held blocks with the finished reply`, async () => {
        const menu = '[CHOICES]\n1. Take the cup\n2. Decline politely\n[/CHOICES]';
        const original = `${reply}\n\n${menu}`;
        for (const rewritten of [reply.toUpperCase(), `${reply.toUpperCase()}\n\n${menu}`]) {
            const { draft } = await runPromptTransformStages({
                agents: agents(['a1', 'r1']), text: original, parallel, isAppend,
                runAppend: async group => ({ outputs: [{ agent: group[0], text: `${original}\n\n${menu}` }] }),
                runRewrite: async () => ({ text: rewritten }),
            });
            assert.equal(composePromptTransformDraft(draft, join), `${reply.toUpperCase()}\n\n${menu}`);
        }
    });
}

for (const failure of ['stop', 'throw']) {
    test(`an append ${failure} waits for all parallel rewrites and prevents synthesis`, async () => {
        const calls = [];
        let releaseRewrite;
        const held = new Promise(resolve => { releaseRewrite = resolve; });
        let rewriteFinished = false;
        const run = runPromptTransformStages({
            agents: agents(['a1', 'r1', 'r2']), text: reply, parallel: true, isAppend,
            runRewrite: async agent => {
                calls.push(agent.id);
                await held;
                rewriteFinished = true;
                return { text: 'Rewritten' };
            },
            runAppend: async () => {
                calls.push('a1');
                if (failure === 'throw') throw new Error('append failed');
                return { stop: true };
            },
        });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(rewriteFinished, false);
        releaseRewrite();
        if (failure === 'throw') await assert.rejects(run, /append failed/);
        else assert.equal((await run).stopped, true);
        assert.equal(rewriteFinished, true);
        assert.deepEqual(calls, ['r1', 'r2', 'a1']);
    });
}

test('a stopped parallel batch preserves the original reply', async () => {
    const calls = [];
    const { draft, stopped } = await runPromptTransformStages({
        agents: agents(['a1', 'r1', 'a2']), text: 'Reply', parallel: true, isAppend,
        runRewrite: async () => {
            calls.push('rewrite');
            return { text: 'Partly rewritten', stop: true };
        },
        runAppend: async group => {
            calls.push('append');
            return { outputs: group.map(agent => ({ agent, text: 'Menu' })) };
        },
    });
    assert.equal(stopped, true);
    assert.deepEqual(calls.sort(), ['append', 'rewrite']);
    assert.equal(composePromptTransformDraft(draft, join), 'Reply');
});

test('a failing rewrite waits for the append group before the error surfaces', async () => {
    let appendFinished = false;
    await assert.rejects(runPromptTransformStages({
        agents: agents(['a1', 'r1']), text: 'Reply', parallel: true, isAppend,
        runRewrite: async () => { throw new Error('rewrite failed'); },
        runAppend: async () => {
            await new Promise(resolve => setTimeout(resolve, 5));
            appendFinished = true;
            return { outputs: [] };
        },
    }), /rewrite failed/);
    assert.equal(appendFinished, true);
});

const isFinalPass = agent => agent.id.startsWith('t');

for (const parallel of [false, true]) {
    test(`${parallel ? 'parallel' : 'sequential'} final-pass rewrites edit the finished body after every other stage`, async () => {
        const calls = [];
        const { draft, stopped } = await runPromptTransformStages({
            agents: agents(['t1', 'r1', 'a1', 'r2']), text: reply, parallel, isAppend, isFinalPass,
            runRewrite: async (agent, body) => {
                calls.push([agent.id, body]);
                return { text: agent.id === 't1' ? `Translated: ${body}` : `${body} (${agent.id})` };
            },
            runAppend: async group => ({ outputs: group.map(agent => ({ agent, text: 'Menu' })) }),
            runSynthesis: async (original, rewrites) => {
                assert.deepEqual(rewrites.map(item => item.agent.id), ['r1', 'r2']);
                return { text: 'Combined reply' };
            },
        });
        const finished = parallel ? 'Combined reply' : `${reply} (r1) (r2)`;
        assert.equal(stopped, false);
        assert.deepEqual(calls.at(-1), ['t1', finished]);
        assert.equal(calls.filter(([id]) => id === 't1').length, 1);
        assert.equal(composePromptTransformDraft(draft, join), `Translated: ${finished}\n\nMenu`);
    });
}

test('ordered stages also run final-pass rewrites last', async () => {
    const order = [];
    const { draft } = await runOrderedPromptTransformStages({
        agents: agents(['t1', 'r1']), text: reply, isAppend, isFinalPass,
        runRewrite: async (agent, body) => {
            order.push(agent.id);
            return { text: `${body}+${agent.id}` };
        },
        runAppend: async () => ({ outputs: [] }),
    });
    assert.deepEqual(order, ['r1', 't1']);
    assert.equal(draft.body, `${reply}+r1+t1`);
});

test('a stop before the final pass skips the translation', async () => {
    const calls = [];
    const { draft, stopped } = await runPromptTransformStages({
        agents: agents(['r1', 't1']), text: reply, isAppend, isFinalPass,
        runRewrite: async agent => {
            calls.push(agent.id);
            return { text: 'Edited', stop: true };
        },
        runAppend: async () => ({ outputs: [] }),
    });
    assert.equal(stopped, true);
    assert.deepEqual(calls, ['r1']);
    assert.equal(draft.body, 'Edited');
});

test('an empty or disallowed final-pass result keeps the finished body', async () => {
    for (const [outcome, isAgentAllowed] of [[{ text: '  ' }, () => true], [{}, () => true], [{ text: 'Translated' }, () => false]]) {
        const { draft, stopped } = await runPromptTransformStages({
            agents: agents(['r1', 't1']), text: reply, parallel: true, isAppend, isFinalPass, isAgentAllowed,
            runRewrite: async agent => agent.id === 't1' ? outcome : { text: 'Edited' },
            runAppend: async () => ({ outputs: [] }),
        });
        assert.equal(stopped, false);
        assert.equal(draft.body, isAgentAllowed() ? 'Edited' : reply);
    }
});
