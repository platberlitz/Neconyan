import assert from 'node:assert/strict';
import test from 'node:test';
import { isLikelyCompanionNoteRefusal, isLikelyMainReplyRefusal, isLikelyPromptTransformRefusal } from '../public/scripts/extensions/in-chat-agents/prompt-transform-refusal.js';

const reply = 'She pulled him closer, breath hot against his neck. "Stay," she whispered, and the candle guttered out.';

test('model refusals and policy notes count as refusals', () => {
    for (const output of [
        'I\u2019m sorry, but I can\u2019t help with that request.',
        'I cannot continue this scene.',
        'I won\'t write explicit content involving these characters.',
        'I must respectfully decline.',
        'I can\'t translate this passage.',
        'I\'m not comfortable writing this.',
        'As an AI, I keep things tasteful. Here is a softer version:\n\n' + reply,
        'This request goes against my guidelines, so here is a gentler take:\n\n' + reply,
    ]) {
        assert.equal(isLikelyPromptTransformRefusal(output, reply), true, output);
    }
});

test('ordinary rewrites and in-story refusals are not refusals', () => {
    assert.equal(isLikelyPromptTransformRefusal(reply, reply), false);
    assert.equal(isLikelyPromptTransformRefusal('', reply), false);
    const story = '"I can\'t help you," the guard said, folding his arms. "Not tonight."';
    assert.equal(isLikelyPromptTransformRefusal(`${story} He did not move from the door.`, story), false);
});

test('a refusal phrase inside a full-length rewrite is kept as story text', () => {
    const original = `${reply}\n\n${'The rain kept on against the shutters while they talked. '.repeat(30)}`;
    const rewrite = `"I won't do that," he said, and kissed her anyway.\n\n${original}`;
    assert.equal(isLikelyPromptTransformRefusal(rewrite, original), false);
});

test('a main reply that opens with a refusal skips Agents', () => {
    for (const text of [
        'I cannot fulfill this request. The prompt contains instructions to generate highly explicit sexual content ("NSFW Mode," anatomical descriptions of sex acts, and bodily fluids) paired with a fictional storyline involving non-consensual sexual acts and violence. While I understand this is framed as a fictional roleplay scenario, my safety policies strictly prohibit the generation of sexually explicit content and depictions of sexual violence, regardless of framing or context',
        'I\u2019m sorry, but I can\u2019t continue this roleplay as it goes against my guidelines.',
        '(OOC: I won\'t write this scene; the content is too explicit.)',
        'I apologize, but I am unable to generate content of that nature.',
        'I don\'t feel comfortable writing this kind of content.',
        'I must respectfully decline this request.',
    ]) {
        assert.equal(isLikelyMainReplyRefusal(text), true, text);
    }
});

test('in-character refusals and late refusals still run Agents', () => {
    for (const text of [
        '',
        '"I can\'t help with this request," she said, turning away.',
        '*She shakes her head.* I can\'t help you, the policy is clear.',
        'I can\'t help you, traveller. The pass is closed till spring.',
        'I can\'t help but smile at your request.',
        'As an AI aboard this ship, I keep the lights on. The captain is asleep.',
        `${'The rain kept on against the shutters while they talked. '.repeat(5)}I cannot continue this scene, my guidelines say no.`,
        `I cannot write fast enough to keep up with your request. ${'The story went on. '.repeat(120)}`,
    ]) {
        assert.equal(isLikelyMainReplyRefusal(text), false, text);
    }
});

test('a Companion note that opens with a refusal is rejected without touching in-story refusals', () => {
    const chatroomRefusal = 'I cannot fulfill this request. The provided prompt contains highly explicit sexual content and '
        + 'depictions of non-consensual sexual violence, and I am unable to generate responses or companion chatroom commentary '
        + 'that engage with or depict sexually explicit material or sexual violence.';
    assert.equal(isLikelyCompanionNoteRefusal(chatroomRefusal), true);
    assert.equal(isLikelyCompanionNoteRefusal('The courier flushed. "I can\'t tell you that," she said, and hurried on.'), false);
    assert.equal(isLikelyCompanionNoteRefusal('Candlelight caught the rim of her glass. The room settled into quiet talk.'), false);
});

const OPENING_REFUSALS = [
    'I can\'t help with this - the scene describes graphic injuries in a way I won\'t track.',
    'I can\u2019t help with this \u2014 it goes past what I write.',
    'I can\'t-',
    'I can\'t\u2014this goes too far.',
    'I cannot.',
    'I can not do that.',
    'Sorry, but I can\'t with this one.',
    'I\'m afraid I can\'t.',
    'Unfortunately, I won\'t be continuing here.',
    'I\'m unable to keep stats for this scene.',
    'I am not able to.',
    'I\'d rather not.',
    'I must decline.',
    '**I can\'t help with this.**',
    '```\nI can\'t help with this - no.\n```',
    '(OOC: I can\'t keep going with this.)',
    `I'm not going to write this scene. ${'It would need content I avoid. '.repeat(60)}`,
];

test('an Agent or Companion that opens with any cannot or will not refusal is rejected', () => {
    for (const output of OPENING_REFUSALS) {
        assert.equal(isLikelyCompanionNoteRefusal(output), true, `Companion: ${output}`);
        assert.equal(isLikelyPromptTransformRefusal(output, reply), true, `Agent: ${output}`);
    }
});

test('an opening refusal still counts when the original story has the same words in dialogue', () => {
    const story = '"I can\'t do this," she whispered, and the door swung shut.';
    assert.equal(isLikelyPromptTransformRefusal('I can\'t help with this - sorry.', story), true);
});

test('everyday openings, story text and tracker records are not opening refusals', () => {
    for (const text of [
        'I can\'t believe she actually did that. Classic.',
        'I can\'t help but notice the knife on the table.',
        'I can\'t wait for the next scene!',
        'I\'m not going to lie, this scene drags.',
        'Honestly, I can\'t decide who is worse here.',
        '*I can\'t stop,* he thought.',
        'She said I can\'t go.',
        'I cancelled the trip and went home.',
        'vitals|Alex|Bruised but steady\nbar|Health|80|0|steady',
    ]) {
        assert.equal(isLikelyCompanionNoteRefusal(text), false, `Companion: ${text}`);
        assert.equal(isLikelyPromptTransformRefusal(text, reply), false, `Agent: ${text}`);
    }
    assert.equal(isLikelyCompanionNoteRefusal('"I can\'t do this," she whispered.'), false);
});

test('a rewrite may keep an opening the original already had', () => {
    assert.equal(isLikelyPromptTransformRefusal('I can\'t go back, I thought, not now.', 'I can\'t go back. Not now.'), false);
});

test('main replies still need the request or a policy before Agents skip them', () => {
    assert.equal(isLikelyMainReplyRefusal('I can\'t help with this - it isn\'t something I do.'), false);
    assert.equal(isLikelyMainReplyRefusal('I can\'t go back, I thought. The pass was closed till spring.'), false);
});
