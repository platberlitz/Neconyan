const key = text => String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

function makerSlot(scene, decision, person) {
    if (scene.when || scene.decisions.length !== 1
        || Object.keys(decision).some(field => !['id', 'prompt', 'options'].includes(field))
        || !/^(?:c[12]|r[1-9]\d*)s[1-9]\d*$/.test(scene.id)) return null;
    const ids = decision.options.map(option => option.id);
    if (decision.options.at(-1)?.effects?.length || decision.options.some(option =>
        Object.keys(option).some(field => !['id', 'label', 'effects', 'npc'].includes(field))
        || (option.npc && option.npc !== option.id)
        || option.effects?.some(effect => effect.type !== 'meter.add' || effect.amount <= 0
            || ![option.id, scene.route].includes(effect.npc)))) return null;

    if (['story', 'testimony'].includes(scene.kind) && decision.id === `${scene.id}-side` && scene.route === 'common'
        && ids.at(-1) === 'nobody' && ids.length > 1
        && ids.slice(0, -1).every(id => scene.present?.includes(id) && person(id))) return 'side';
    if (scene.kind === 'free-time' && decision.id === `${scene.id}-spend`) {
        if (ids.join(',') === 'walk,rest' && scene.route === 'own-way') return 'hour-alone';
        if (ids.at(-1) === 'alone' && ids.length > 1 && ids.slice(0, -1).every(person)) return 'hour';
    }
    if (scene.kind === 'story' && decision.id === `${scene.id}-keep` && scene.route !== 'common'
        && ids.join(',') === 'stay,go') return 'keep';
    return null;
}

const WORDS = {
    side: [
        ['Whose side do you take?', name => `Speak up for ${name}`, 'Stay out of it'],
        ['Who has your support?', name => `Tell ${name} you are on their side`, 'Tell them you are staying neutral'],
        ['How do you weigh in?', name => `Make it clear you stand with ${name}`, 'Decline to take sides'],
        ['Would you back anyone here?', name => `Say you are backing ${name}`, 'Keep your support to yourself'],
        ['What side will you say you are on?', name => `State your support for ${name}`, 'Say you will not pick a side'],
    ],
    hour: [
        ['Who would you like to spend this time with?', name => `Ask ${name} to stay and talk`, 'Take the time for yourself'],
        ['Would you like some company?', name => `Find a quiet moment to talk with ${name}`, 'Spend a quiet moment on your own'],
        ['How would you like to spend this time?', name => `Invite ${name} to spend some time with you`, 'Give yourself some time alone'],
        ['Would you like to share this time with someone?', name => `Ask ${name} to join you for a while`, 'Enjoy the time on your own'],
        ['Who would you like to see?', name => `See if ${name} has time for you`, 'Spend the time by yourself'],
    ],
    'hour-alone': [
        ['How do you spend your time alone?', () => 'Go for a long walk', 'Stay in and rest'],
        ['Would you rather walk or rest?', () => 'Head out on foot', 'Take a break where you are'],
        ['What would suit you now?', () => 'Spend the time walking', 'Spend the time resting'],
    ],
    keep: [
        ['Do you see this through now?', () => 'Stay and see it through', 'Leave it for another day'],
        ['Do you want to carry on?', () => 'Stay with what is happening', 'Come back to it another day'],
        ['Can this wait?', () => 'Remain and deal with it now', 'Leave and take it up later'],
    ],
};

/** Restore copied words only where the Maker's IDs still identify the actions. */
export function makerMenuWords(scenes, { person, place }) {
    const menus = new Map();
    const candidates = [];
    for (const scene of scenes) {
        for (const decision of scene.decisions ?? []) {
            const family = makerSlot(scene, decision, person);
            if (!family) continue;
            const labels = decision.options.map(option => key(option.label));
            const signature = JSON.stringify([...labels].sort());
            menus.set(signature, (menus.get(signature) ?? 0) + 1);
            candidates.push({ scene, decision, family, signature, repeatedButton: new Set(labels).size !== labels.length });
        }
    }
    const words = new Map();
    const used = new Map();
    for (const { scene, decision, family, signature, repeatedButton } of candidates) {
        if (!repeatedButton && menus.get(signature) < 2) continue;
        const variants = WORDS[family];
        const index = used.get(family) ?? 0;
        used.set(family, index + 1);
        const [ask, accept, decline] = variants[index % variants.length];
        const where = place(scene.place);
        const prompt = where && `${where}. ${ask}`.length <= 160 ? `${where}. ${ask}` : ask;
        words.set(decision.id, {
            prompt,
            labels: new Map(decision.options.map(({ id }, n) => [
                id,
                n === decision.options.length - 1 ? decline : accept(person(id)),
            ])),
        });
    }
    return words;
}

const recovered = new WeakMap();

/** Cached by immutable world; no private goals, future narration or state in these words. */
export function recoveredMakerMenu(world, sceneId, decisionId) {
    const story = world?.sealed?.kamige;
    if (!story || !['build', 'stock'].includes(world.checks?.source) || world.sealed.storyGenders
        || story.scripts?.scenes?.[sceneId]) return null;
    if (!recovered.has(world)) {
        const names = new Map(world.sealed.cast.map(entry => [entry.id, entry.name]));
        const places = new Map(world.sealed.locations.map(entry => [entry.id, entry.name]));
        recovered.set(world, makerMenuWords(story.chart.scenes, { person: id => names.get(id), place: id => places.get(id) }));
    }
    return recovered.get(world).get(decisionId) ?? null;
}

export function recoveredMakerCard(world, card) {
    const { scene, decision, option } = card?.decision ?? {};
    const text = decision && recoveredMakerMenu(world, scene, decision)?.labels.get(option);
    return text ? { ...card, text } : card;
}
