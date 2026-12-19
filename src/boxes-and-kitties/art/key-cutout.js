// Removes a flat or softly lit coloured backdrop that image providers paint
// behind a requested sprite. Providers do not always paint the exact key colour
// they are asked for (PixAI returns a hot rose pink for magenta), and the
// backdrop can carry lighting, so the backdrop is measured from the picture's
// own border as a smooth colour surface instead of a fixed colour.

const BAND = 4;
const OPAQUE = 200;
// Edge pixels within EDGE of the backdrop are unmixed against figure pixels within REACH.
const EDGE = 5;
const REACH = 8;

function solve(matrix, vector) {
    const n = vector.length;
    const a = matrix.map((row, i) => [...row, vector[i]]);
    for (let col = 0; col < n; col += 1) {
        let pivot = col;
        for (let row = col + 1; row < n; row += 1) {
            if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
        }
        if (Math.abs(a[pivot][col]) < 1e-9) return null;
        [a[col], a[pivot]] = [a[pivot], a[col]];
        for (let row = 0; row < n; row += 1) {
            if (row === col) continue;
            const factor = a[row][col] / a[col][col];
            for (let k = col; k <= n; k += 1) a[row][k] -= factor * a[col][k];
        }
    }
    return a.map((row, i) => row[n] / row[i]);
}

const terms = (u, v) => [1, u, v, u * u, v * v, u * v];

function fitSurface(samples) {
    const coeffs = [];
    for (let channel = 0; channel < 3; channel += 1) {
        const m = Array.from({ length: 6 }, () => new Array(6).fill(0));
        const b = new Array(6).fill(0);
        for (const s of samples) {
            const t = terms(s.u, s.v);
            for (let i = 0; i < 6; i += 1) {
                b[i] += t[i] * s.c[channel];
                for (let j = 0; j < 6; j += 1) m[i][j] += t[i] * t[j];
            }
        }
        // A light ridge keeps one-sided borders (a figure covering an edge) stable.
        for (let i = 1; i < 6; i += 1) m[i][i] += 1e-3 * samples.length;
        const fit = solve(m, b);
        if (!fit) return null;
        coeffs.push(fit);
    }
    return coeffs;
}

function surfaceAt(coeffs, u, v, out) {
    const t = terms(u, v);
    for (let channel = 0; channel < 3; channel += 1) {
        let value = 0;
        for (let i = 0; i < 6; i += 1) value += coeffs[channel][i] * t[i];
        out[channel] = value;
    }
    return out;
}

function borderSamples(bitmap) {
    const { data, width, height } = bitmap;
    const band = Math.max(1, Math.min(BAND, Math.floor(Math.min(width, height) / 8)));
    const out = [];
    const take = (x, y) => {
        const i = (y * width + x) * 4;
        out.push({ u: x / (width - 1), v: y / (height - 1), c: [data[i], data[i + 1], data[i + 2]], a: data[i + 3] });
    };
    for (let y = 0; y < height; y += 1) {
        if (y < band || y >= height - band) {
            for (let x = 0; x < width; x += 1) take(x, y);
            continue;
        }
        for (let x = 0; x < band; x += 1) take(x, y);
        for (let x = width - band; x < width; x += 1) take(x, y);
    }
    return out;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Measures a coloured backdrop from the picture border. Returns null unless at
 * least 60% of the border sits close to one smooth, saturated colour surface,
 * so plain, pale, transparent or busy backgrounds are never treated as a key.
 */
export function measureBorderKey(bitmap) {
    if (!bitmap?.data || bitmap.width < 32 || bitmap.height < 32) return null;
    const all = borderSamples(bitmap);
    let samples = all.filter(s => s.a >= OPAQUE);
    if (samples.length < all.length * 0.5) return null;
    let coeffs = null;
    let limit = 64;
    const at = [0, 0, 0];
    for (let round = 0; round < 4; round += 1) {
        coeffs = fitSurface(samples);
        if (!coeffs) return null;
        const errors = samples.map(s => dist(s.c, surfaceAt(coeffs, s.u, s.v, at))).sort((a, b) => a - b);
        limit = Math.max(18, Math.min(64, errors[Math.floor(errors.length / 2)] * 3 + 8));
        const kept = samples.filter(s => dist(s.c, surfaceAt(coeffs, s.u, s.v, at)) <= limit);
        if (kept.length < 24) return null;
        samples = kept;
    }
    const near = all
        .filter(s => s.a >= OPAQUE)
        .map(s => dist(s.c, surfaceAt(coeffs, s.u, s.v, at)))
        .filter(e => e <= limit)
        .sort((a, b) => a - b);
    const share = near.length / all.length;
    if (share < 0.6) return null;
    const mean = [0, 0, 0];
    for (const s of samples) for (let c = 0; c < 3; c += 1) mean[c] += s.c[c] / samples.length;
    if (Math.max(...mean) - Math.min(...mean) < 80) return null;
    // The surface must stay one saturated colour across the whole picture.
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
        const c = surfaceAt(coeffs, u, v, at);
        if (Math.max(...c) - Math.min(...c) < 60 || dist(c, mean) > 120) return null;
    }
    const noise = near[Math.min(near.length - 1, Math.floor(near.length * 0.95))];
    return { colour: mean.map(Math.round), coeffs, share, noise };
}

/**
 * Share of the border band that is still opaque.
 */
export function opaqueBorderShare(bitmap) {
    const border = borderSamples(bitmap);
    return border.filter(s => s.a >= 24).length / border.length;
}

const keyThreshold = key => Math.max(24, Math.min(42, Math.round(key.noise * 1.25 + 10)));

/**
 * Share of the border band still showing the measured backdrop, opaque.
 */
export function keyBorderShare(bitmap, key) {
    const border = borderSamples(bitmap);
    const limit = keyThreshold(key);
    const at = [0, 0, 0];
    return border.filter(s => s.a >= 24 && dist(s.c, surfaceAt(key.coeffs, s.u, s.v, at)) <= limit).length / border.length;
}

/**
 * Opaque pixels anywhere in the picture that still show the measured backdrop.
 */
export function keyPixelCount(bitmap, key) {
    const { data, width, height } = bitmap;
    const limit = keyThreshold(key);
    const at = [0, 0, 0];
    let count = 0;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            if (data[i + 3] < OPAQUE) continue;
            surfaceAt(key.coeffs, x / (width - 1), y / (height - 1), at);
            if (dist([data[i], data[i + 1], data[i + 2]], at) <= limit) count += 1;
        }
    }
    return count;
}

/**
 * Cuts the measured backdrop out: everything joined to the border that matches
 * the backdrop surface, plus enclosed gaps (between arms, under hair) that match
 * it clearly. Edge pixels get partial transparency by unmixing the backdrop
 * colour, so hair and glasses keep soft edges without a coloured fringe. A
 * result that does not clear the border, or clears almost everything, is put
 * back untouched and reported as not applied.
 */
export function cutMeasuredKey(bitmap, key) {
    const { data, width, height } = bitmap;
    const n = width * height;
    const original = new Uint8ClampedArray(data);
    const threshold = keyThreshold(key);
    // Backdrop in shadow is the key colour made darker: close to it and on the line from black to it.
    const loose = Math.max(threshold, Math.min(48, threshold + 21));
    const d = new Float32Array(n);
    const shade = new Float32Array(n);
    const keyAt = new Float32Array(n * 3);
    const at = [0, 0, 0];
    for (let y = 0; y < height; y += 1) {
        const v = y / (height - 1);
        for (let x = 0; x < width; x += 1) {
            const p = y * width + x;
            surfaceAt(key.coeffs, x / (width - 1), v, at);
            keyAt[p * 3] = at[0];
            keyAt[p * 3 + 1] = at[1];
            keyAt[p * 3 + 2] = at[2];
            const i = p * 4;
            d[p] = data[i + 3] < 24 ? -1 : Math.hypot(data[i] - at[0], data[i + 1] - at[1], data[i + 2] - at[2]);
            const s = (data[i] * at[0] + data[i + 1] * at[1] + data[i + 2] * at[2]) / (at[0] * at[0] + at[1] * at[1] + at[2] * at[2] || 1);
            shade[p] = s < 0.55 || s > 1.15 ? 255 : Math.hypot(data[i] - s * at[0], data[i + 1] - s * at[1], data[i + 2] - s * at[2]);
        }
    }
    const keyish = p => d[p] >= 0 && (d[p] <= threshold || (d[p] <= loose && shade[p] <= 14));
    // kind: 1 = backdrop, 2 = edge band, 0 = figure.
    const kind = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;
    const seed = p => {
        if (kind[p] === 0 && (d[p] < 0 || keyish(p))) {
            kind[p] = 1;
            queue[tail++] = p;
        }
    };
    for (let x = 0; x < width; x += 1) {
        seed(x);
        seed((height - 1) * width + x);
    }
    for (let y = 0; y < height; y += 1) {
        seed(y * width);
        seed(y * width + width - 1);
    }
    while (head < tail) {
        const p = queue[head++];
        const x = p % width;
        if (x > 0) seed(p - 1);
        if (x < width - 1) seed(p + 1);
        if (p >= width) seed(p - width);
        if (p < n - width) seed(p + width);
    }
    // Enclosed gaps: clearly backdrop-coloured regions the border flood cannot reach.
    const seen = new Uint8Array(n);
    const members = new Int32Array(n);
    const minPocket = Math.max(12, Math.round(n * 0.00002));
    const maxPocket = Math.round(n * 0.1);
    // Thin gaps carry many blended pixels, so a pocket counts when enough of it is clean backdrop.
    const clean = Math.max(10, key.noise * 2.5);
    let pockets = 0;
    let ambiguous = 0;
    for (let start = 0; start < n; start += 1) {
        if (kind[start] || seen[start] || !keyish(start)) continue;
        let count = 0;
        let core = 0;
        let qh = 0;
        members[count++] = start;
        seen[start] = 1;
        while (qh < count) {
            const p = members[qh++];
            if (d[p] <= clean || shade[p] <= 8) core += 1;
            const x = p % width;
            const around = [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width];
            for (const q of around) {
                if (q < 0 || q >= n || seen[q] || kind[q] || !keyish(q)) continue;
                seen[q] = 1;
                members[count++] = q;
            }
        }
        if (count < minPocket) continue;
        if (count > maxPocket || core < count * 0.35) {
            ambiguous += count;
            continue;
        }
        pockets += 1;
        for (let k = 0; k < count; k += 1) kind[members[k]] = 1;
    }
    // Edge band: figure pixels within five pixels of the backdrop, where painted
    // edges and their glow blend into it.
    for (let p = 0; p < n; p += 1) {
        if (kind[p] !== 1) continue;
        const x = p % width;
        const y = (p - x) / width;
        for (let dy = -EDGE; dy <= EDGE; dy += 1) {
            const yy = y + dy;
            if (yy < 0 || yy >= height) continue;
            for (let dx = -EDGE; dx <= EDGE; dx += 1) {
                const xx = x + dx;
                if (xx < 0 || xx >= width) continue;
                const q = yy * width + xx;
                if (kind[q] === 0 && d[q] >= 0) kind[q] = 2;
            }
        }
    }
    let removed = 0;
    for (let p = 0; p < n; p += 1) {
        if (kind[p] !== 1) continue;
        data[p * 4 + 3] = 0;
        removed += 1;
    }
    for (let p = 0; p < n; p += 1) {
        if (kind[p] !== 2) continue;
        const i = p * 4;
        const k = [keyAt[p * 3], keyAt[p * 3 + 1], keyAt[p * 3 + 2]];
        const x = p % width;
        const y = (p - x) / width;
        // The figure colour behind a blended edge is the nearby untouched figure pixel
        // that best explains this pixel as a mix of it and the backdrop.
        const c = [original[i], original[i + 1], original[i + 2]];
        const u = [c[0] - k[0], c[1] - k[1], c[2] - k[2]];
        let alpha = null;
        let fg = null;
        let bestErr = 40 * 40;
        for (let dy = -REACH; dy <= REACH; dy += 1) {
            const yy = y + dy;
            if (yy < 0 || yy >= height) continue;
            for (let dx = -REACH; dx <= REACH; dx += 1) {
                const xx = x + dx;
                if (xx < 0 || xx >= width) continue;
                const q = yy * width + xx;
                if (kind[q] !== 0 || d[q] < 0) continue;
                const j = q * 4;
                const f0 = original[j] - k[0];
                const f1 = original[j + 1] - k[1];
                const f2 = original[j + 2] - k[2];
                const len = f0 * f0 + f1 * f1 + f2 * f2;
                if (len < 40 * 40) continue;
                const a = Math.max(0, Math.min(1, (u[0] * f0 + u[1] * f1 + u[2] * f2) / len));
                const e0 = u[0] - a * f0;
                const e1 = u[1] - a * f1;
                const e2 = u[2] - a * f2;
                const err = e0 * e0 + e1 * e1 + e2 * e2;
                if (err <= bestErr) {
                    bestErr = err;
                    alpha = a;
                    fg = [original[j], original[j + 1], original[j + 2]];
                }
            }
        }
        if (alpha === null) alpha = (d[p] - threshold) / 30;
        alpha = Math.max(0, Math.min(1, alpha));
        if (alpha < 0.06) {
            data[i + 3] = 0;
            continue;
        }
        if (alpha >= 0.5) {
            for (let ch = 0; ch < 3; ch += 1) {
                data[i + ch] = Math.round(k[ch] + (c[ch] - k[ch]) / alpha);
            }
        } else if (fg) {
            data[i] = fg[0];
            data[i + 1] = fg[1];
            data[i + 2] = fg[2];
        }
        data[i + 3] = Math.round(original[i + 3] * alpha);
    }
    const clear = 1 - opaqueBorderShare(bitmap);
    const removedShare = removed / n;
    if (clear < 0.85 || removedShare < 0.05 || removedShare > 0.97) {
        data.set(original);
        return { applied: false, reason: clear < 0.85 ? 'border_not_cleared' : 'implausible_cut', pockets: 0, ambiguous, threshold };
    }
    return { applied: true, removedShare, pockets, ambiguous, threshold };
}
