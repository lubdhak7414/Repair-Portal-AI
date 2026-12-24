// Query strings can be repeated (arrays) or junk; fall back to safe values
export const first = (value) => (Array.isArray(value) ? value[0] : value);

export const positiveInt = (value, fallback, max = 1000) => {
  const n = Math.floor(Number(first(value)));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
};

export const text = (value) => (typeof first(value) === 'string' ? first(value) : undefined);

// Earliest calendar date that is still "today" somewhere (UTC-12)
export const isPastDate = (value) =>
  new Date(value).toISOString().slice(0, 10) < new Date(Date.now() - 12 * 3600 * 1000).toISOString().slice(0, 10);
