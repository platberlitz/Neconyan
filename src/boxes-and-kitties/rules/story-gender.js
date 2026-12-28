export const WORKROOM_PEOPLE = Object.freeze(['miso', 'taro', 'nori']);
export const STORY_GENDERS = Object.freeze(['male', 'female', 'neutral']);

const words = {
    male: { they: 'he', them: 'him', their: 'his', theirs: 'his', themself: 'himself', is: 'is', has: 'has', s: 's' },
    female: { they: 'she', them: 'her', their: 'her', theirs: 'hers', themself: 'herself', is: 'is', has: 'has', s: 's' },
    neutral: { they: 'they', them: 'them', their: 'their', theirs: 'theirs', themself: 'themself', is: 'are', has: 'have', s: '' },
};

export function workroomStoryGenders(defaults, chosen) {
    return Object.fromEntries(WORKROOM_PEOPLE.map(id => [
        id,
        [chosen?.[id], defaults?.[id]].find(value => STORY_GENDERS.includes(value)) ?? 'neutral',
    ]));
}

export function storyWords(text, genders) {
    if (!genders || typeof text !== 'string') return text;
    return text.replace(/\{(miso|taro|nori)\.(they|them|their|theirs|themself|is|has|s)\}/gi, (token, id, word) => {
        const gender = genders[id.toLowerCase()];
        if (!STORY_GENDERS.includes(gender)) return token;
        const key = word.toLowerCase();
        const value = words[gender][key];
        return key === word ? value : value.charAt(0).toUpperCase() + value.slice(1);
    });
}

export function storyPronouns(name, gender) {
    if (!STORY_GENDERS.includes(gender)) return '';
    const { they, them, their } = words[gender];
    return `${name} uses ${they}/${them}/${their} pronouns.`;
}

/** A written line can ask about one person's gender; story paths cannot. */
export function isStoryGenderCondition(when) {
    const gender = when?.gender;
    return gender && Object.keys(when).length === 1 && Object.keys(gender).length === 2
        && WORKROOM_PEOPLE.includes(gender.npc) && STORY_GENDERS.includes(gender.value);
}

/** The world's other authored words are also laid out once, before the table opens. */
export function layOutWorkroomWorld(world, genders, voices) {
    world.sealed.storyGenders = genders;
    const layOut = part => {
        for (const [key, value] of Object.entries(part)) {
            // Scripts may also have gender-conditional lines; they are laid out when shown.
            if (part === world.sealed.kamige && key === 'scripts') continue;
            if (typeof value === 'string') part[key] = storyWords(value, genders);
            else if (value && typeof value === 'object') layOut(value);
        }
    };
    layOut(world.public);
    layOut(world.sealed);
    for (const person of world.sealed.cast) {
        if (!voices?.[person.id]) continue;
        person.storyVoice = `${voices[person.id]} ${storyPronouns(person.name, genders[person.id])}`;
    }
}
