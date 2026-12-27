/** The sums behind the Usage page. Free of DOM access, so the tests can run them on their own. */

const SUMS = ['replies', 'counted', 'input', 'output', 'cached', 'reasoning', 'timed', 'time', 'waited', 'wait'];

/** The local date a number of days before `now`, written as the server writes it. */
export function dayBefore(days, now = new Date()) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

/** The rows of the last `days` days, today included. Without a number, every row. */
export function rowsWithin(rows, days, now = new Date()) {
    if (!days) return rows;
    const first = dayBefore(days - 1, now);
    return rows.filter(row => row.day >= first);
}

/**
 * What a row cost in dollars. A cost the provider sent is used as it is; other replies with token counts are estimated from the
 * provider's listed price. `unpriced` counts the replies whose cost nobody knows, so they never pass for free ones.
 */
export function rowCost(row, prices = {}) {
    const sent = Math.min(row.costed, row.replies);
    const rest = Math.max(0, row.counted - row.costed);
    const price = prices[row.provider]?.[row.model];
    if (!price || !rest) return { cost: row.cost, estimated: 0, unpriced: row.replies - sent };
    const full = (row.input * price.input + row.output * price.output) / 1_000_000;
    return { cost: row.cost + full * rest / row.counted, estimated: rest, unpriced: Math.max(0, row.replies - sent - rest) };
}

/** Adds rows together. */
export function sumRows(rows, prices = {}) {
    const total = { ...Object.fromEntries(SUMS.map(key => [key, 0])), cost: 0, estimated: 0, unpriced: 0 };
    for (const row of rows) {
        for (const key of SUMS) total[key] += row[key] ?? 0;
        const { cost, estimated, unpriced } = rowCost(row, prices);
        total.cost += cost;
        total.estimated += estimated;
        total.unpriced += unpriced;
    }
    return total;
}

/** One total per day, model, preset or feature. Days run newest first, everything else by tokens and then by replies. */
export function groupRows(rows, field, prices = {}) {
    const groups = new Map();
    for (const row of rows) {
        // The same model name can come from two providers at two prices.
        const key = field === 'model' ? JSON.stringify([row.provider, row.model]) : row[field];
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    const totals = [...groups].map(([key, members]) => ({
        key,
        name: members[0][field],
        provider: field === 'model' ? members[0].provider : '',
        // The public model whose price stands in, when the provider lists none of its own.
        pricedAs: field === 'model' ? prices[members[0].provider]?.[members[0].model]?.as ?? '' : '',
        ...sumRows(members, prices),
    }));
    if (field === 'day') return totals.sort((a, b) => b.name.localeCompare(a.name));
    return totals.sort((a, b) => (b.input + b.output) - (a.input + a.output) || b.replies - a.replies);
}
