const integer = /^-?\d+$/;

// Recover JSON integers before JavaScript rounding so existing PostgreSQL
// bigint values and Android Long amounts retain their exact wire format.
export function parseInteger(_key, value, context) {
  if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) &&
      integer.test(context?.source ?? '')) return BigInt(context.source);
  return value;
}

export const serializeInteger = (_key, value) =>
  typeof value === 'bigint' ? JSON.rawJSON(value.toString()) : value;

export const parseRecord = (value) => JSON.parse(value, parseInteger);
export const encodeRecord = (value) => JSON.stringify(value, serializeInteger);

export const maxAmount = 9223372036854775807n;
