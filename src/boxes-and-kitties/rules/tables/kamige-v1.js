// Rules pack bk-kamige/1: the numbers a kamige (a visual novel) runs on. It is
// a pack of its own with its own hash, so every other pack's hash stays as it
// was. Campaigns never read it. Per-length lists run short, standard, long, epic.

export const KAMIGE_RULES_VERSION = 'bk-kamige/1';

const byLength = (short, standard, long, epic) => ({ short, standard, long, epic });

/** Warm stages, lowest first; `closeness` and `safety` are what a stage also needs. */
const STAGES = [
    { id: 'stranger', label: 'Stranger', from: 0 },
    { id: 'noticed', label: 'Noticed', from: 1 },
    { id: 'acquaintance', label: 'Acquaintance', from: 3 },
    { id: 'familiar', label: 'Familiar', from: 5 },
    { id: 'friendly', label: 'Friendly', from: 8 },
    { id: 'close', label: 'Close', from: 11 },
    { id: 'confidant', label: 'Confidant', from: 14, safety: 6 },
    { id: 'intimate', label: 'Intimate', from: 17, closeness: 8 },
    { id: 'devoted', label: 'Devoted', from: 19, closeness: 9, safety: 9 },
];

/** Cold stages by how far Safety is below nothing: -1 first. */
const COLD_STAGES = [
    { id: 'wary', label: 'Wary' },
    { id: 'guarded', label: 'Guarded' },
    { id: 'resentful', label: 'Resentful' },
    { id: 'hostile', label: 'Hostile' },
    { id: 'nemesis', label: 'Nemesis' },
];

export const KAMIGE_TABLES = Object.freeze({
    version: KAMIGE_RULES_VERSION,
    chapters: 3,
    // Scenes a chapter shows on one path.
    scenes: byLength(4, 5, 7, 9),
    sceneKinds: ['story', 'testimony', 'free-time', 'route-lock', 'finale'],
    scene: { title: 60, goal: 200, present: 3, checked: 2 },
    decisions: { perScene: 2, minOptions: 2, maxOptions: 4, prompt: 160, labelMin: 12, labelMax: 140 },
    // What a line that was cut short still hands over: what the story needs, never closeness.
    summaryEffects: ['fact.reveal', 'flag.set', 'item.add'],
    effects: ['meter.add', 'bond.condition', 'bond.reveal'],
    testimonies: {
        count: byLength(1, 2, 3, 4),
        statements: [3, 6],
        contradictions: [1, 3],
        patience: 5,
        wrongPresent: 1,
        press: 0,
        pausedResolve: 1,
        decisivePerRoute: 1,
    },
    deductions: { perChapter: 2, pool: 3, wrong: 1 },
    meters: {
        max: 4,
        name: 12,
        icons: 12,
        perRole: 1,
        range: [0, 10],
        safetyRange: [-5, 10],
        effect: [-2, 2],
        perPersonPerScene: 2,
        storyPerScene: 2,
    },
    offers: {
        story: { total: 3, perMeter: 2 },
        freeTime: { closeness: 1 },
        heart: { closeness: 2, safety: 1 },
        gift: { closeness: 1, perPersonPerChapter: 1 },
    },
    stages: STAGES,
    coldStages: COLD_STAGES,
    complicatedApart: 5,
    stageRungsPerScene: 1,
    // Half the scenes of a path. Gifts and help come on top of what the scenes give, so the top word waits for these.
    topStageAfterScenes: byLength(6, 8, 11, 14),
    // Standard asks for Close: Confidant needs 9 points after the lock and only 8 are on offer.
    goodEndingStage: byLength('close', 'close', 'intimate', 'devoted'),
    // Harm of a failed check is that of a standard chapter's scenes, spread over this many.
    harmSharedByScenes: byLength(5, 5, 7, 9),
    comfort: { spareScenes: 2, points: 1.5 },
    bonded: { min: 2, max: 5, soloRoute: 1 },
    routesWithPerson: byLength(2, 4, 5, 5),
    tags: [
        'honest', 'teasing', 'protective', 'blunt', 'playful', 'gentle', 'patient', 'bold',
        'practical', 'curious', 'flattering', 'generous', 'humble', 'loyal', 'independent', 'secretive',
        'reckless', 'careful', 'formal', 'romantic', 'sarcastic', 'forgiving', 'stubborn', 'pushy',
    ],
    tagsPerPerson: { likes: 4, dislikes: 4 },
    freeTimePerChapter: byLength(1, 2, 2, 2),
    routeLock: { chapter: 2, announcedScenesBefore: 1, stage: 'friendly' },
    momentPictures: 6,
    saves: { slots: 20, automatic: 4 },
    script: { linesPerScene: 40, line: 600, followUps: 8, scenesAtOnce: 3, total: 1200000 },
    carry: { endings: 64, routes: 16, facts: 80, bytes: 65536 },
    reading: { statesPerScene: 32, bytes: 131072 },
});
