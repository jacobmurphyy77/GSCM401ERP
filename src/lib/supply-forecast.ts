export type ForecastOrder = {
  location_id: string; payment_status: string; status: string; requested_at: string | null;
  sales_order_lines?: { item_id: string; quantity: number }[] | null;
};
export type ForecastWeek = { start: string; quantity: number };
const dayMs = 86400000;
const dateFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Business dates use Utah time. UTC arithmetic below operates on dates, not elapsed local hours. */
function businessDay(value: string): number | null {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = dateFormatter.formatToParts(date);
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day'));
}
const iso = (day: number) => new Date(day).toISOString().slice(0, 10);
export function forecastHistory(orders: ForecastOrder[], itemId: string, locationId: string, asOf: string) {
  const today = businessDay(asOf);
  if (today === null) throw new Error('Refresh the workspace to load a valid forecast date.');
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * dayMs;
  const start = monday - 8 * 7 * dayMs;
  const weeks: ForecastWeek[] = Array.from({ length: 8 }, (_, index) => ({ start: iso(start + index * 7 * dayMs), quantity: 0 }));
  for (const order of orders) {
    if (order.location_id !== locationId || order.payment_status !== 'paid' || !['confirmed', 'fulfilled', 'closed'].includes(order.status) || !order.requested_at) continue;
    const day = businessDay(order.requested_at);
    if (day === null || day < start || day >= monday) continue;
    for (const line of order.sales_order_lines ?? []) {
      const quantity = Number(line.quantity);
      if (line.item_id === itemId && Number.isSafeInteger(quantity) && quantity > 0) weeks[Math.floor((day - start) / (7 * dayMs))].quantity += quantity;
    }
  }
  const total = weeks.reduce((sum, week) => sum + week.quantity, 0);
  return { weeks, total, weeklyAverage: total / 8, forecastStart: iso(today), windowStart: iso(start), windowEnd: iso(monday - dayMs) };
}
export function expectedBikeQuantity(average: number, weeks: number) {
  if (!Number.isFinite(average) || average < 0 || !Number.isInteger(weeks) || weeks < 1 || weeks > 12) throw new Error('Use a valid weekly average and a forecast of 1 to 12 weeks.');
  return Math.ceil(average * weeks);
}
/** Integer weekly buckets always add back to the user's complete forecast quantity. */
export function forecastWeeks(start: string, quantity: number, weeks: number): ForecastWeek[] {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 10000 || !Number.isInteger(weeks) || weeks < 1 || weeks > 12) throw new Error('Enter a whole forecast quantity from 0 to 10,000.');
  const first = Date.parse(`${start}T00:00:00Z`);
  if (!Number.isFinite(first)) throw new Error('Refresh the forecast date.');
  return Array.from({ length: weeks }, (_, i) => ({ start: iso(first + i * 7 * dayMs), quantity: Math.floor(quantity / weeks) + (i < quantity % weeks ? 1 : 0) }));
}
