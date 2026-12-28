/* Battle label maps, apart from labels.js to keep battle.js lean. */

const titleCase = v => String(v || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

const BANDS = Object.freeze({ trivial: 'Trivial', easy: 'Easy', standard: 'Standard', hard: 'Hard', severe: 'Severe', desperate: 'Desperate' });
const STATUSES = Object.freeze({
    wounded: 'Wounded', bleeding: 'Bleeding', poisoned: 'Poisoned', frightened: 'Frightened',
    exhausted: 'Exhausted', marked: 'Marked', cornered: 'Cornered', inspired: 'Inspired', hidden: 'Hidden',
});
const ROLES = Object.freeze({ vanguard: 'Vanguard', striker: 'Striker', support: 'Support', controller: 'Controller' });

export const STANCE_CHOICES = Object.freeze([
    Object.freeze({ id: 'balanced', label: 'Balanced', note: 'Fights as they see fit.' }),
    Object.freeze({ id: 'aggressive', label: 'Aggressive', note: 'Hits harder, guards less.' }),
    Object.freeze({ id: 'protective', label: 'Protective', note: 'Stays close and covers you.' }),
    Object.freeze({ id: 'supportive', label: 'Supportive', note: 'Helps and sets up combos.' }),
]);

export const bandLabel = b => BANDS[b] ?? titleCase(b);
export const statusLabel = s => STATUSES[s] ?? titleCase(s);
export const roleLabel = r => ROLES[r] ?? 'Ally';
export const isBattleRole = r => Object.hasOwn(ROLES, String(r ?? '').toLowerCase());
export const stanceLabel = s => STANCE_CHOICES.find(e => e.id === s)?.label ?? 'Balanced';
export const calloutLevelLabel = l => (l >= 3 ? 'Harsh reckoning' : l === 2 ? 'Firm check' : 'Gentle nudge');
export const clockUrgent = clock => Number(clock?.max) > 0 && (Number(clock?.now) || 0) >= clock.max * 0.75;
export const clockLine = (label, clock) => `${label} ${Number(clock?.now) || 0} of ${Number(clock?.max) || 0}`;
