/**
 * How the application writes dates, shares and addresses. One form each, everywhere.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** "18 Dec 2027", in UTC: a cover ends on the same day for every reader. */
export function formatDay(seconds: number | bigint): string {
  const d = new Date(Number(seconds) * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Dec 2027" */
export function formatMonth(seconds: number | bigint): string {
  const d = new Date(Number(seconds) * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** A share of one as "34.0%". */
export function formatShare(x: number, digits = 1): string {
  return `${(x * 100).toFixed(digits)}%`;
}

/** "0x64…28dB" */
export function shortAddress(address: string): string {
  return address.length < 10 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** "$31,117,870": whole dollars, for the detail pages. */
export function formatDollars(amount: bigint): string {
  const whole = (amount < 0n ? -amount : amount) / 1_000_000n;
  return `${amount < 0n ? '-' : ''}$${whole.toLocaleString('en-US')}`;
}

/** "Aviation, casualty, property cat": the first as written, the rest in lower case. */
export function lineList(lines: readonly string[]): string {
  return lines.map((line, i) => (i === 0 ? line : keepAcronym(line))).join(', ');
}

function keepAcronym(line: string): string {
  return /^[A-Z&]{2,4}$/.test(line.trim()) ? line : line.toLowerCase();
}
