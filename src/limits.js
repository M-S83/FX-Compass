// Fixed limits, in pounds. The pretend pot is tracked here, not taken from the practice account's much larger balance.
export const LIMITS = Object.freeze({
  pot: 500, perOrder: 125, perMarket: 250, ordersPerDay: 4,
  maxLoss: 100, // buying stops once the pot is down this much
  priceGap: 0.01, quoteAgeMs: 15 * 60000,
});
const EPS = 1e-9;
// London prices are quoted in pence (GBX) or pounds. Other currencies are refused.
export const pounds = (price, currency) => { if (currency === 'GBX') return price / 100; if (currency === 'GBP') return price; throw new Error('Only markets priced in pounds or pence'); };

// Returns the reasons an order may not be sent. An empty list means it may.
export function check(order, { account, book, quote, sentToday, now }, limits = LIMITS) {
  const { quantity, limitPrice, currency } = order, why = [];
  if (!order.key || !order.ticker || !order.reason) why.push('The order needs a key, a market and a reason');
  if (!Number.isFinite(quantity) || quantity === 0) why.push('Bad quantity');
  if (!Number.isFinite(limitPrice) || !(limitPrice > 0)) why.push('Bad price');
  if (!['GBP', 'GBX'].includes(currency)) why.push('Only markets priced in pounds or pence');
  if (account.currency !== 'GBP') why.push('The account must be in pounds');
  const age = now - quote?.at;
  if (!(quote?.price > 0) || !(age >= 0 && age <= limits.quoteAgeMs)) why.push('No fresh price');
  else if (!(Math.abs(limitPrice / quote.price - 1) <= limits.priceGap)) why.push('The order price is too far from the market price');
  if (why.length) return why;

  if (sentToday >= limits.ordersPerDay) why.push('Daily order limit reached');
  const held = book.held[order.ticker] ?? 0;
  if (quantity < 0) { if (-quantity > held + EPS) why.push('Cannot sell more than is held'); return why; }
  const cost = quantity * pounds(limitPrice, currency);
  if (!Number.isFinite(book.value)) why.push('The pot cannot be valued');
  else if (limits.pot - book.value >= limits.maxLoss) why.push('Loss limit reached, so buying is paused');
  if (cost > limits.perOrder + EPS) why.push('Over the limit for one order');
  if (held * pounds(quote.price, currency) + cost > limits.perMarket + EPS) why.push('Over the limit for one market');
  if (cost > book.cash + EPS) why.push('Not enough left in the pot');
  if (cost > account.cash + EPS) why.push('Not enough cash in the practice account');
  return why;
}
