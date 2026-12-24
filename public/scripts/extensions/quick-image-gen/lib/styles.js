import { uiText } from '../../../ui-text.js';

/** Shared Quick Image Gen style choices for the browser and saved server requests. */
export const QIG_STYLES = Object.freeze({
    none: { name: 'None', prefix: '', suffix: '' },
    anime: { name: 'Anime', prefix: 'anime style, anime artwork, 2D illustration, anime key visual, ', suffix: ', sharp lineart, anime coloring, vibrant colors' },
    photorealistic: { name: uiText('Photorealistic'), prefix: 'realistic, photorealistic, hyperrealistic, ', suffix: ', 8k uhd, dslr' },
    digitalart: { name: uiText('Digital Art'), prefix: 'digital painting, concept art, ', suffix: ', artstation' },
    oilpainting: { name: uiText('Oil Painting'), prefix: 'oil painting, classical, ', suffix: ', renaissance style' },
    watercolor: { name: uiText('Watercolor'), prefix: 'watercolor painting, ', suffix: ', soft edges, flowing colors' },
    pencilsketch: { name: uiText('Pencil Sketch'), prefix: 'pencil sketch, graphite, ', suffix: ', hand drawn' },
    inkdrawing: { name: uiText('Ink Drawing'), prefix: 'ink drawing, lineart, ', suffix: ', pen and ink' },
    pixelart: { name: uiText('Pixel Art'), prefix: 'pixel art, 16-bit, ', suffix: ', retro game style' },
    render3d: { name: uiText('3D Render'), prefix: '3d render, octane render, ', suffix: ', unreal engine 5' },
    cyberpunk: { name: uiText('Cyberpunk'), prefix: 'cyberpunk, neon lights, ', suffix: ', futuristic, sci-fi' },
    fantasy: { name: 'Fantasy', prefix: 'fantasy art, magical, ', suffix: ', ethereal, mystical' },
    comicbook: { name: uiText('Comic Book'), prefix: 'comic book style, bold lines, ', suffix: ', halftone' },
    manga: { name: uiText('Manga'), prefix: 'manga style, japanese manga, black and white, ', suffix: ', screentone, ink' },
    chibi: { name: uiText('Chibi'), prefix: 'chibi, cute anime, kawaii, ', suffix: ', super deformed, adorable' },
    ghibli: { name: uiText('Ghibli'), prefix: 'studio ghibli style, anime, miyazaki, ', suffix: ', whimsical, hand painted' },
    ukiyoe: { name: uiText('Ukiyo-e'), prefix: 'ukiyo-e, ', suffix: ', japanese woodblock print' },
    artnouveau: { name: uiText('Art Nouveau'), prefix: 'art nouveau, ornate, ', suffix: ', decorative, mucha style' },
    artdeco: { name: uiText('Art Deco'), prefix: 'art deco, geometric, ', suffix: ', 1920s style' },
    impressionist: { name: uiText('Impressionist'), prefix: 'impressionist, monet style, ', suffix: ', soft brushstrokes' },
    surrealist: { name: uiText('Surrealist'), prefix: 'surrealist, dreamlike, ', suffix: ', dali style' },
    popart: { name: uiText('Pop Art'), prefix: 'pop art, warhol style, ', suffix: ', bold colors' },
    minimalist: { name: uiText('Minimalist'), prefix: 'minimalist, simple, ', suffix: ', clean lines' },
    gothic: { name: uiText('Gothic'), prefix: 'gothic, dark, macabre, ', suffix: ', victorian' },
    steampunk: { name: uiText('Steampunk'), prefix: 'steampunk, victorian sci-fi, ', suffix: ', brass and gears' },
    vaporwave: { name: uiText('Vaporwave'), prefix: 'vaporwave, 80s aesthetic, ', suffix: ', synthwave, retrowave' },
    lowpoly: { name: uiText('Low Poly'), prefix: 'low poly, geometric, ', suffix: ', polygonal 3d' },
    isometric: { name: uiText('Isometric'), prefix: 'isometric, isometric view, ', suffix: ', game asset' },
    stainedglass: { name: uiText('Stained Glass'), prefix: 'stained glass, colorful glass, ', suffix: ', cathedral' },
    graffiti: { name: uiText('Graffiti'), prefix: 'graffiti art, street art, ', suffix: ', urban' },
    charcoal: { name: uiText('Charcoal'), prefix: 'charcoal drawing, smudged, ', suffix: ', dramatic shadows' },
    pastel: { name: 'Pastel', prefix: 'pastel colors, soft, ', suffix: ', dreamy, light' },
    filmnoir: { name: uiText('Film Noir'), prefix: 'noir, black and white, ', suffix: ', high contrast, dramatic' },
    vintagephoto: { name: uiText('Vintage Photo'), prefix: 'vintage photo, old photograph, ', suffix: ', sepia, aged' },
    polaroid: { name: uiText('Polaroid'), prefix: 'polaroid, instant photo, ', suffix: ', nostalgic' },
    cinematic: { name: uiText('Cinematic'), prefix: 'cinematic, movie still, ', suffix: ', dramatic lighting, anamorphic' },
    portrait: { name: 'Portrait', prefix: 'portrait photography, ', suffix: ', studio lighting, professional' },
    landscape: { name: 'Landscape', prefix: 'landscape photography, ', suffix: ', nature, scenic' },
    macro: { name: 'Macro', prefix: 'macro photography, close-up, ', suffix: ', detailed' },
    abstract: { name: uiText('Abstract'), prefix: 'abstract, non-representational, ', suffix: ', shapes and colors' },
    psychedelic: { name: uiText('Psychedelic'), prefix: 'psychedelic, trippy, ', suffix: ', vibrant, kaleidoscopic' },
    darkfantasy: { name: uiText('Dark Fantasy'), prefix: 'dark fantasy, grimdark, ', suffix: ', elden ring style' },
    moeanime: { name: uiText('Moe Anime'), prefix: 'anime style, cute anime, moe, kawaii, ', suffix: ', adorable, soft colors' },
    retroanime: { name: uiText('90s Anime'), prefix: '90s anime style, retro anime, cel animation, ', suffix: ', vintage anime, old school anime' },
});

export function applyQuickImageStyle(prompt, styleId) {
    const style = Object.hasOwn(QIG_STYLES, styleId) ? QIG_STYLES[styleId] : null;
    return style && styleId !== 'none' ? `${style.prefix}${prompt}${style.suffix}` : prompt;
}
