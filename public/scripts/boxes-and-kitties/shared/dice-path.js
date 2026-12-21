/* Seeded flight for the grand roll: the same turn and roll always tumble the same way. */

export const FACE_COUNT = 8;

function mix(a, b) {
    let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b | 0, 0xc2b2ae35);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
    return h >>> 0;
}

export function diceDigits(roll) {
    const n = Math.min(100, Math.max(1, Math.trunc(Number(roll)) || 1));
    return { tens: n === 100 ? 0 : Math.floor(n / 10), units: n % 10 };
}

export const tensFace = t => `${t}0`;

export function dicePath(turn, roll) {
    const { tens, units } = diceDigits(roll);
    let h = mix(Number(turn) || 0, Number(roll) || 0);
    const next = range => {
        h = mix(h, 0x27d4eb2f);
        return h % range;
    };
    const faces = [];
    for (let i = 0; i < FACE_COUNT - 1; i++) {
        let t = next(10);
        let u = next(10);
        if (i === FACE_COUNT - 2) {
            if (t === tens) t = (t + 1 + next(9)) % 10;
            if (u === units) u = (u + 1 + next(9)) % 10;
        }
        faces.push([t, u]);
    }
    faces.push([tens, units]);
    return {
        spinA: 540 + next(361),
        spinB: -(540 + next(361)),
        driftX: next(25) - 12,
        driftY: next(17) - 8,
        faces,
    };
}
