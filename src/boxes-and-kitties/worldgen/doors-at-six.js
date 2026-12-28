const FIGHT_FLAGS = new Set(['foes_scattered', 'foes_yielded', 'taken_captive', 'rivals_stood_aside']);
const FIGHT_SKILLS = new Set(['melee', 'ranged']);
const LEADS = [
    { id: 'miso_first_line', label: 'Miso has a first line' },
    { id: 'taro_page_two', label: 'Taro has page two' },
    { id: 'nori_surprise_ready', label: 'Nori has finished the paper street' },
];

/** Build out keeps the original layout even when the story is renamed. */
export function hasDoorsLayout(build) {
    return build?.kind !== 'kamige' && build?.origin?.layout?.seed === 'bundled|doors-at-six';
}

/** The six places and five last checks keep their existing identities. */
export function quietWorkroomSkeleton(skeleton) {
    const nori = skeleton.cast.find(person => person.id === 'nori');
    if (nori) {
        nori.disposition = 'wary';
        nori.health = 16;
    }
    skeleton.flags.list = [...skeleton.flags.list.filter(flag => !FIGHT_FLAGS.has(flag.id)), ...LEADS];
    for (const place of skeleton.locations) {
        place.affordances = place.affordances.filter(action => !FIGHT_SKILLS.has(action.skill));
    }
    skeleton.locations[3].affordances[0].factOnSuccess = 'f1';
    skeleton.locations[4].affordances[4].factOnSuccess = 'f3';
    skeleton.acts[0].factOnComplete = 'f5';
    for (const act of skeleton.acts) {
        act.pushOn.stakes = ['time'];
        act.pushOn.text = 'Leave the rest of this place for later and get on';
    }
    const broom = skeleton.lootTables[2][1];
    broom.tags = ['tool'];
    broom.bonus = { ...broom.bonus, skill: 'athletics' };
    for (const action of skeleton.finale) {
        action.skills = action.skills.filter(skill => !FIGHT_SKILLS.has(skill));
        if (FIGHT_SKILLS.has(action.skill)) action.skill = action.skills[0];
    }
    skeleton.endings[0].when = { all: [{ flag: 'goal_won' }, ...LEADS.map(({ id }) => ({ flag: id }))] };
    skeleton.endings[1].when = { flag: 'goal_won' };
    delete skeleton.endings[2].when;
    delete skeleton.endings[3].when;
    skeleton.encounters = [];
    skeleton.bestiary = [];
}

/** These facts have their own discovery and stay out of the generic pool. */
export const WORKROOM_DISCOVERIES = Object.freeze(['f1', 'f3', 'f5']);
