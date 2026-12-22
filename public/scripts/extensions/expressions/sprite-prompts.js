const FRAMING = {
    bust: [
        'Framing: bust portrait, chest and shoulders visible, face centered, same head size in every sprite.',
        'Use a straight-on front view at eye level. Keep shoulders square to the camera and do not change the camera distance.',
        'Position the character identically in every image: head near the top with a small even margin, body centered horizontally, same scale and crop. The character must occupy the same area of the frame each time.',
    ].join('\n'),
    full_body: [
        'Framing: full body sprite, entire character visible from head to feet, centered with consistent scale.',
        'Use a straight-on front-facing standing pose at eye level. Keep the same body pose and camera distance in every sprite.',
        'Position the character identically in every image: feet near the bottom, head near the top, centered horizontally, same scale and crop. The character must occupy the same area of the frame each time.',
    ].join('\n'),
};

const FRAMING_LIVELY = {
    bust: [
        'Framing: bust portrait from the chest up, same head size in every sprite.',
        'Camera at eye level and at the same distance every time. The body may turn up to a three-quarter view and the head may tilt or turn to suit the mood, with both eyes in view and the chin level.',
        'Anchor: the head sits in the upper middle of the picture with a small even margin above the hair, and the chest is centred on the bottom edge. Hands may come up into the frame near the face or chest. Apart from the cut at the chest, keep every part of the character a clear gap inside the picture edges.',
    ].join('\n'),
    full_body: [
        'Framing: full body sprite, the entire character visible from head to feet, same figure size in every sprite.',
        'Camera at eye level and at the same distance every time. The body may turn up to a three-quarter view, lean, shift weight or gesture to suit the mood, with both eyes in view and the chin level.',
        'Anchor: the feet stay planted at the same spot near the bottom centre of the picture and the head stays near the top. Keep arms, hands, hair and clothing a clear gap inside every picture edge; pull a gesture in closer rather than letting it leave the frame.',
    ].join('\n'),
};

export const EXPRESSION_SPRITE_POSES = ['lively', 'steady'];
export const EXPRESSION_ART_CUES_LIMIT = 400;

/** Face, upper body and (full body only) legs. Gestures stay close to the body so the cutout keeps a clear border, and no line lifts the chin. */
export const EXPRESSION_POSES = Object.freeze({
    neutral: {
        face: 'calm attentive eyes, relaxed brows, mouth closed and soft',
        pose: 'body turned slightly to one side, shoulders relaxed, arms loose at the sides with hands clear of the body',
        stance: 'weight even on both feet, feet a little apart',
    },
    admiration: {
        face: 'wide bright eyes, raised brows, soft open smile',
        pose: 'body turned three-quarters, leaning a little forward, hands clasped in front of the chest',
        stance: 'weight forward on the balls of the feet',
    },
    amusement: {
        face: 'eyes crinkled, lopsided grin, one brow raised',
        pose: 'head tilted to one side, shoulders loose, one hand near the mouth as if holding back a laugh',
        stance: 'weight on one leg, hip shifted',
    },
    anger: {
        face: 'brows pulled hard down, eyes narrowed and fierce, teeth clenched',
        pose: 'shoulders squared and raised, leaning forward, one fist clenched at chest height',
        stance: 'feet planted wide, weight forward',
    },
    annoyance: {
        face: 'flat half-lidded eyes, one brow down, mouth pressed thin to one side',
        pose: 'body turned partly away, head turned back toward the viewer, arms crossed tight',
        stance: 'weight on the back leg, one foot angled out',
    },
    approval: {
        face: 'warm steady eyes, relaxed brows, confident closed smile',
        pose: 'body angled slightly, head dipped in a small nod, one hand giving a thumbs up near the shoulder',
        stance: 'relaxed, weight on one leg',
    },
    caring: {
        face: 'soft eyes, brows gently raised in the middle, tender small smile',
        pose: 'leaning a little toward the viewer, head tilted, one open hand held out palm up at chest height',
        stance: 'one foot half a step forward',
    },
    confusion: {
        face: 'one brow up and one down, eyes squinted, mouth slightly open and crooked',
        pose: 'head tilted clearly to one side, one shoulder raised, one hand scratching the side of the head',
        stance: 'weight on one leg, other knee slightly bent',
    },
    curiosity: {
        face: 'wide interested eyes, brows raised, lips slightly parted',
        pose: 'leaning forward from the waist, body turned three-quarters, head tilted, one finger resting on the chin',
        stance: 'one foot forward, weight on the front foot',
    },
    desire: {
        face: 'half-lidded eyes with a steady gaze, slight flush, small parted-lip smile',
        pose: 'body turned three-quarters with one shoulder toward the viewer, head tipped slightly down, one hand resting at the collarbone',
        stance: 'weight on one hip, one knee relaxed',
    },
    disappointment: {
        face: 'lowered eyes, brows drawn up in the middle, mouth turned down',
        pose: 'shoulders dropped and rounded, head lowered and turned slightly aside, arms hanging limp',
        stance: 'weight sunk, feet close together',
    },
    disapproval: {
        face: 'stern narrowed eyes, brows low, lips pressed into a flat frown',
        pose: 'body turned three-quarters, sideways look back at the viewer, one hand on the hip, the other raised with a wagging finger',
        stance: 'standing tall, weight on the back foot',
    },
    disgust: {
        face: 'nose wrinkled, upper lip curled, eyes narrowed, brows pulled down',
        pose: 'head and shoulders pulled back and turned away, one hand raised palm out as if pushing something away',
        stance: 'leaning back, one foot stepping back',
    },
    embarrassment: {
        face: 'strong blush across the cheeks, eyes looking away to the side, wobbly small smile',
        pose: 'shoulders hunched up, head ducked and turned partly aside, one hand rubbing the back of the neck',
        stance: 'knees together, one toe turned in',
    },
    excitement: {
        face: 'sparkling wide eyes, brows high, big open-mouthed smile',
        pose: 'leaning forward, body turned slightly, both fists pumped at chest height with elbows tucked in',
        stance: 'bouncing on the toes, knees bent',
    },
    fear: {
        face: 'eyes wide with small pupils, brows raised and drawn together, mouth open and tense',
        pose: 'shrinking back with shoulders raised, body turned partly away, both hands held up close in front of the chest',
        stance: 'leaning back, one foot stepping back, knees bent',
    },
    gratitude: {
        face: 'gentle closed-eye smile, relaxed brows',
        pose: 'head bowed slightly forward, one hand pressed flat over the heart, shoulders soft',
        stance: 'feet together, a slight bow from the waist',
    },
    grief: {
        face: 'eyes squeezed shut with tears, brows twisted upward, mouth trembling open',
        pose: 'head bowed low and turned aside, shoulders collapsed inward, one hand covering part of the face, the other clutching the chest',
        stance: 'knees slightly bent, body curled inward',
    },
    joy: {
        face: 'eyes curved into happy arcs, cheeks lifted, wide open smile',
        pose: 'body turned slightly, head tilted to one side, one hand raised in an open wave at shoulder height',
        stance: 'light on the feet, one heel lifted',
    },
    love: {
        face: 'soft half-closed eyes, warm blush, gentle adoring smile',
        pose: 'head tilted, shoulders relaxed and leaning toward the viewer, both hands together over the heart',
        stance: 'weight on one leg, one foot tucked behind the other',
    },
    nervousness: {
        face: 'eyes darting to the side, brows raised and uneven, tight shaky smile',
        pose: 'shoulders drawn up, body turned a little away, fingers fidgeting together in front of the chest',
        stance: 'feet close together, weight shifting',
    },
    optimism: {
        face: 'bright forward-looking eyes, brows lifted, open confident smile',
        pose: 'chest open, shoulders back, body turned three-quarters, one fist in a small encouraging pump at shoulder height',
        stance: 'one foot forward, standing tall',
    },
    pride: {
        face: 'self-assured eyes, one brow slightly raised, satisfied closed smile',
        pose: 'chest out, shoulders back, body turned three-quarters, both hands on the hips',
        stance: 'feet apart, standing tall and solid',
    },
    realization: {
        face: 'eyes suddenly wide, brows shot up, mouth a small open \'oh\'',
        pose: 'body straightening, head turned slightly, one index finger raised beside the face',
        stance: 'rising slightly on the toes',
    },
    relief: {
        face: 'eyes closed softly, brows relaxed, loose breathing-out smile',
        pose: 'shoulders dropping, head tipped slightly forward, one hand resting flat on the chest',
        stance: 'weight settling back on the heels, knees loose',
    },
    remorse: {
        face: 'eyes lowered and wet, brows drawn up in the middle, lips pressed together',
        pose: 'head bowed and turned slightly aside, shoulders rounded, one hand gripping the opposite upper arm',
        stance: 'feet together, weight pulled back',
    },
    sadness: {
        face: 'downcast glossy eyes, brows slanted up in the middle, small downturned mouth',
        pose: 'head lowered and tilted to one side, shoulders slumped, arms wrapped loosely around the body',
        stance: 'feet close together, weight on the heels',
    },
    surprise: {
        face: 'eyes wide open, brows high, mouth open in a round gasp',
        pose: 'upper body rocking back, shoulders raised, both hands up beside the chest with fingers spread',
        stance: 'one foot stepping back, knees slightly bent',
    },
});

export const EXPRESSION_SPRITE_BACKGROUNDS = ['green', 'magenta', 'white'];

const BACKGROUND_KEYS = {
    green: 'one flat solid chroma-key green (#00FF00)',
    magenta: 'one flat solid chroma-key magenta (#FF00FF)',
};

const NEGATIVE = [
    'three-quarter view', '3/4 view', 'side view', 'profile view', 'looking away', 'rotated shoulders',
    'tilted head', 'tilted camera', 'dutch angle', 'top-down view', 'low angle', 'different crop',
    'different zoom', 'different outfit', 'different hairstyle', 'different accessories',
    'busy background', 'checkerboard background', 'transparent checkerboard',
    'transparency grid', 'alpha checkerboard', 'gray checkerboard', 'captions', 'labels', 'text',
    'expression names', 'overlapping cells', 'sprites crossing cell boundaries', 'cut off character', 'adjacent sprite fragments',
];

const NEGATIVE_TURNED_POSES = ['three-quarter view', '3/4 view', 'side view', 'looking away', 'rotated shoulders', 'tilted head'];

const NEGATIVE_LIVELY = [
    ...NEGATIVE.filter(item => !NEGATIVE_TURNED_POSES.includes(item)),
    'back view', 'from behind', 'head thrown back', 'cropped head', 'cropped hands', 'extra limbs',
    'emote symbols', 'motion lines', 'speech bubble',
];

/** Callers that name no pose keep the steady look. */
export function getExpressionSpritePose(value) {
    return value === 'lively' ? 'lively' : 'steady';
}

export function getExpressionPose(label, framing = 'bust') {
    const name = String(label ?? '').trim();
    const key = name.toLowerCase();
    const row = Object.hasOwn(EXPRESSION_POSES, key) ? EXPRESSION_POSES[key] : {
        face: `a clear, strong ${name} expression`,
        pose: `posture, shoulders, head angle and hands that carry ${name}, body turned up to three-quarters`,
        stance: `weight and feet placed to suit ${name}`,
    };
    return { ...row, stance: framing === 'full_body' ? row.stance : '' };
}

export function cleanArtCues(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, EXPRESSION_ART_CUES_LIMIT).trim();
}

export function getExpressionSpriteBackground(value) {
    return EXPRESSION_SPRITE_BACKGROUNDS.includes(value) ? value : 'green';
}

export function getExpressionSpriteNegative(background, pose = 'steady') {
    const extra = getExpressionSpriteBackground(background) === 'white'
        ? ['opaque background', 'colored background']
        : ['gradient background', 'textured background', 'cast shadow', 'white background', 'transparent background'];
    return [...(getExpressionSpritePose(pose) === 'lively' ? NEGATIVE_LIVELY : NEGATIVE), ...extra].join(', ');
}

/** An edit draws one picture from a reference, so the sheet-only phrases would be noise. */
export function getExpressionSpriteEditNegative(background, pose = 'steady') {
    const sheetOnly = ['overlapping cells', 'sprites crossing cell boundaries', 'adjacent sprite fragments'];
    return getExpressionSpriteNegative(background, pose).split(', ').filter(item => !sheetOnly.includes(item)).join(', ');
}

export function getExpressionSpriteBackgroundInstructions(background) {
    const key = BACKGROUND_KEYS[getExpressionSpriteBackground(background)];
    if (!key) {
        return 'Use a true transparent background. If true alpha transparency is unavailable, use flat pure white only. Never draw a checkerboard or transparency grid.';
    }
    return [
        `Background: fill the entire canvas, edge to edge, with ${key}. This background rule replaces any transparency or white background instruction.`,
        'No gradient, shading, texture, floor, cast shadow, glow, vignette, checkerboard or transparency in the background.',
        'Never use that background colour anywhere on the character, and keep a clear gap of background around the whole outline.',
    ].join('\n');
}

/** The default prompt before background colours, kept so saved copies of it can be upgraded. */
export const TRANSPARENT_DEFAULT_EXPRESSION_SPRITE_PROMPT = [
    '{{generationInstructions}}', '{{sheetInstructions}}',
    'Use these character card details as the source of truth for the character\'s actual appearance:',
    '{{characterCard}}', '{{framingInstructions}}',
    'Preserve the same character identity, species, body, hair, eyes, clothing, accessories, colors, and style described in the card.',
    'Consistency rules: same front-facing angle, same crop, same scale, same head and body position, same outfit, same hairstyle, same accessories, true transparent background.',
    'If true alpha transparency is unavailable, use flat pure white only. Never draw a checkerboard or transparency grid.',
    'Only the facial expression should change. Keep pose, camera, composition, and silhouette stable across all generated expressions.',
    'Clean isolated character sprite, emotional face, production-ready expression sheet tile.',
].join('\n');

export const STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT = [
    '{{generationInstructions}}', '{{sheetInstructions}}',
    'Use these character card details as the source of truth for the character\'s actual appearance:',
    '{{characterCard}}', '{{framingInstructions}}',
    'Preserve the same character identity, species, body, hair, eyes, clothing, accessories, colors, and style described in the card.',
    'Consistency rules: same front-facing angle, same crop, same scale, same head and body position, same outfit, same hairstyle, same accessories, same plain background.',
    '{{backgroundInstructions}}',
    'Only the facial expression should change. Keep pose, camera, composition, and silhouette stable across all generated expressions.',
    'Clean isolated character sprite, emotional face, production-ready expression sheet tile.',
].join('\n');

export const LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT = [
    '{{generationInstructions}}', '{{sheetInstructions}}',
    'Use these character card details as the source of truth for the character\'s actual appearance:',
    '{{characterCard}}',
    'Take skin tone, ethnicity, age, build, species, hair, eyes, clothing and accessories from those details. Do not swap in a default look.',
    '{{framingInstructions}}',
    'Let the whole body act the emotion: posture, shoulders, head angle, hands and gaze as well as the face. Make the expression strong enough to read at thumbnail size.',
    'Consistency rules: same character, same outfit, same hairstyle, same accessories, same colours, same art style, same camera distance, same figure size and the same anchor spot in every image. The pose and head angle change from image to image; the character never does.',
    '{{backgroundInstructions}}',
    'One character only, fully inside the picture. Clean isolated character sprite for a visual novel, expressive face and body language.',
].join('\n');

/** Only a sheet is made of tiles; the saved text keeps the phrase so both modes can share it. */
const SHEET_TILE_PHRASE = ', production-ready expression sheet tile';

export const DEFAULT_EXPRESSION_SPRITE_PROMPT = LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT;

export function getStandardExpressionSpritePrompt(pose) {
    return getExpressionSpritePose(pose) === 'lively' ? LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT : STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT;
}

function truncate(value, limit) {
    const text = String(value || '').replace(/\r/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return text.length <= limit ? text : `${text.slice(0, limit).trim()}...`;
}

export function buildCharacterCardSpritePrompt(fields = {}) {
    return truncate([
        ['Description', fields.description, 1400], ['Creator notes', fields.creatorNotes, 650],
        ['Personality', fields.personality, 450], ['Scenario', fields.scenario, 450], ['Depth note', fields.charDepthPrompt, 350],
    ].map(([label, value, limit]) => {
        const text = truncate(value, limit);
        return text ? `${label}: ${text}` : '';
    }).filter(Boolean).join('\n'), 2400);
}

export function getExpressionSpriteSheetGrid(count) {
    const columns = Math.ceil(Math.sqrt(count));
    return { columns, rows: Math.ceil(count / columns) };
}

function hasPlaceholder(template, key) {
    return new RegExp(`{{\\s*${key}\\s*}}`, 'i').test(template);
}

function fillPlaceholders(template, values) {
    const lookup = new Map(Object.entries(values).map(([key, replacement]) => [key.toLowerCase(), replacement]));
    // One pass, so macro text inside a character card is never expanded again.
    return template.replace(/{{\s*([a-z]+)\s*}}/gi, (match, key) => lookup.has(key.toLowerCase()) ? String(lookup.get(key.toLowerCase()) ?? '') : match);
}

function fromTemplate(template, values) {
    const missing = ['generationInstructions', 'sheetInstructions'].filter(key => values[key] && !hasPlaceholder(template, key));
    const text = fillPlaceholders(template, values);
    const background = hasPlaceholder(template, 'backgroundInstructions') ? '' : values.backgroundInstructions;
    return [missing.map(key => values[key]).join('\n'), text, background].filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The standard prompt without a saved template: lines with nothing to say are left out. */
function fromStandard(pose, values, isSheet) {
    const cardLines = ['Use these character card details', '{{characterCard}}', 'Take skin tone, ethnicity'];
    return getStandardExpressionSpritePrompt(pose).split('\n')
        .filter(line => values.characterCard || !cardLines.some(start => line.startsWith(start)))
        .map(line => isSheet ? line.replace('production-ready expression sheet tile.', 'production-ready expression sheet.') : line.replace(SHEET_TILE_PHRASE, ''))
        .map(line => fillPlaceholders(line, values)).filter(Boolean).join('\n');
}

function artCueLine(context) {
    const [own, everyone] = [cleanArtCues(context.cues), cleanArtCues(context.globalCues)];
    const contains = (long, short) => long.toLowerCase().includes(short.toLowerCase());
    // Each keeps its own limit, so long cues for one person never push out the cues for everyone.
    const cues = contains(own, everyone) ? own : contains(everyone, own) ? everyone : `${own.replace(/[.\s]+$/, '')}. ${everyone}`;
    return cues ? `Art cues from the user (follow these exactly): ${cues}` : '';
}

function actingLines(label, framing) {
    const { face, pose, stance } = getExpressionPose(label, framing);
    return [`Face: ${face}.`, `Pose: ${pose}.${stance ? ` Stance: ${stance}.` : ''}`];
}

function getFraming(value) {
    return Object.hasOwn(FRAMING, value) ? value : 'bust';
}

/** A saved prompt that is one of the standard texts counts as standard; anything else is the person's own. */
export function usesStandardSpritePrompt(promptTemplate) {
    return ['', STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT, LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT].includes(String(promptTemplate || '').trim());
}

function build(labels, context, grid) {
    const characterName = context.characterName || 'character';
    const characterCard = String(context.characterCard || '').trim();
    const framing = getFraming(context.framing);
    const pose = getExpressionSpritePose(context.pose);
    const lively = pose === 'lively';
    const generationInstructions = (grid ? [
        `Create one image containing a matching character expression sheet for ${characterName}.`,
        lively ? 'Give each cell a head angle and upper-body pose that fits its expression, with hands close to the body and every figure fully inside its own cell.' : '',
        artCueLine(context),
    ] : [
        // A custom prompt written for the steady pose keeps the wording it was written against.
        lively || usesStandardSpritePrompt(context.promptTemplate) ? `Create one picture of ${characterName}: a single figure, shown once.`
            : `Create one image in a matching character expression sprite set for ${characterName}.`,
        `Expression to show: ${labels[0]}.`,
        ...(lively ? actingLines(labels[0], framing) : []),
        lively && String(labels[0]).trim().toLowerCase() === 'neutral'
            ? 'This picture is the base for the whole set: nothing held in the hands, hands not in pockets and arms not crossed, with empty background on both sides of the figure so later poses have room to move.' : '',
        artCueLine(context),
    ]).filter(Boolean).join('\n');
    const unused = grid ? grid.columns * grid.rows - labels.length : 0;
    const background = getExpressionSpriteBackground(context.background);
    const backgroundInstructions = getExpressionSpriteBackgroundInstructions(background);
    const keyed = background !== 'white';
    const sheetInstructions = grid ? [
        `Create one complete character expression sheet for ${characterName}.`,
        `Sheet layout: ${grid.columns} columns by ${grid.rows} rows, equal-size cells, row-major order.`,
        `Generate the first ${labels.length} cells using these expressions in order:\n${labels.map((label, index) => `${index + 1}. ${label}`).join('\n')}`,
        unused > 0 ? (keyed ? `Leave the final ${unused} unused cell(s) empty, showing only the background colour.`
            : `Leave the final ${unused} unused cell(s) transparent or flat white.`) : '',
        keyed ? 'Use the same flat background colour across the whole sheet and every cell.'
            : 'Use true alpha transparency for the sheet and every cell. If true transparency is not available, use a flat pure white background only.',
        'Do not draw a checkerboard, transparency grid, gray squares, paper texture, or any background pattern.',
        'No captions, labels, numbers, expression names, borders, gutters, panel outlines, or decorative dividers.',
        'Keep every character, prop, weapon, accessory, hair strand, and shadow fully inside its own cell with clear empty padding on all sides.',
        'Do not let any part of a sprite cross into another cell. Adjacent cells must never overlap or leak into each other.',
        'Each filled cell must contain exactly one clean sprite tile that can be cropped by equal grid coordinates.',
    ].filter(Boolean).join('\n') : '';
    const saved = String(context.promptTemplate || '').trim();
    const template = !grid && saved === STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT ? saved.replace(SHEET_TILE_PHRASE, '') : saved;
    const values = { characterName, characterCard, framing, framingInstructions: (lively ? FRAMING_LIVELY : FRAMING)[framing],
        expression: grid ? 'each listed expression' : labels[0], expressions: labels.join(', '), generationInstructions, sheetInstructions, backgroundInstructions };
    return template ? fromTemplate(template, values) : fromStandard(pose, values, Boolean(grid));
}

export function buildExpressionSpritePrompt(expression, context = {}) { return build([expression], context, null); }
export function buildExpressionSpriteSheetPrompt(expressions, context = {}, grid = getExpressionSpriteSheetGrid(expressions.length)) { return build(expressions, context, grid); }

/** Sent together with the base picture: the picture says who the character is, the text says what they do. */
export function buildExpressionSpriteEditPrompt(expression, context = {}) {
    const framing = getFraming(context.framing);
    const opening = `Redraw the character in the reference picture as a new sprite in the same set, showing: ${expression}.`;
    const background = getExpressionSpriteBackgroundInstructions(context.background);
    const closing = 'One character only. No scenery, no text.';
    const acting = actingLines(expression, framing);
    if (getExpressionSpritePose(context.pose) !== 'lively') {
        return [opening,
            'Keep exactly the same person, outfit, pose, camera and framing as the reference. Change only the facial expression.',
            acting[0], artCueLine(context), background, closing,
        ].filter(Boolean).join('\n');
    }
    return [opening,
        'Keep exactly the same person: face shape, skin tone, hair, eye colour, outfit, accessories, colours, body proportions and art style all match the reference.',
        'Change the facial expression and the body pose. Do not copy the reference pose.',
        ...acting,
        `Keep the same camera distance and figure size as the reference. ${framing === 'full_body'
            ? 'Keep the feet at the same spot near the bottom centre and show the whole figure from head to toe.'
            : 'Keep the head the same size and in the same place in the picture, cut at the chest as in the reference.'}`,
        'Keep every part of the character a clear gap inside the picture edges, chin level, both eyes in view.',
        artCueLine(context), background, closing,
    ].filter(Boolean).join('\n');
}
