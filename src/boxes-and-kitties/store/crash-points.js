/**
 * Named places where a test can make a turn stop as if the process died.
 * Nothing is armed in normal use, so every call is a cheap no-op.
 */
const armed = new Set();

export class SimulatedCrash extends Error {
    constructor(point) {
        super(`Simulated crash at ${point}`);
        this.name = 'SimulatedCrash';
        this.point = point;
    }
}

export function crashPoint(point) {
    if (armed.size && armed.has(point)) {
        armed.delete(point);
        throw new SimulatedCrash(point);
    }
}

crashPoint.isArmed = point => armed.has(point);

export function armCrash(point) {
    armed.add(point);
}

export function disarmCrashes() {
    armed.clear();
}

export function armedCrashes() {
    return [...armed];
}
