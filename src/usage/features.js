const JOB_FEATURES = {
    'roleplay.agent': 'Agents',
    'roleplay.caption': 'Image captions',
    'roleplay.notebook': 'Pawthfinder',
};

const JOB_GROUP_FEATURES = {
    bk: 'Boxes & Kitties',
    conversation: 'Conversation',
    creator: 'Catelier',
    media: 'Images',
    meower: 'Meower',
    roleplay: 'Roleplay',
    scratchpad: 'Scratchpad',
};

/** The name the Usage page shows for a server job, or '' when the job has no name of its own. */
export function jobFeature(type) {
    if (typeof type !== 'string') return '';
    const group = type.split('.')[0];
    return Object.hasOwn(JOB_FEATURES, type)
        ? JOB_FEATURES[type]
        : Object.hasOwn(JOB_GROUP_FEATURES, group) ? JOB_GROUP_FEATURES[group] : '';
}

/** The name of the preset a job's connection used. `material.preset` is the preset's content, not its name. */
export function materialPresetName(material) {
    const active = material?.kind === 'active' ? material.active : null;
    return [material?.profile?.preset, active?.preset_settings_openai, active?.preset]
        .find(name => typeof name === 'string' && name) ?? '';
}
