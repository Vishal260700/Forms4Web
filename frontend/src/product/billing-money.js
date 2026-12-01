const twoDecimalOverrides = new Set(['HUF', 'ISK', 'LBP', 'TWD', 'UGX']);

export function formatBillingAmount(amount, currency) {
  if (!Number.isSafeInteger(amount) || !/^[a-z]{3}$/i.test(currency)) return '—';
  const code = currency.toUpperCase();
  const formatter = new Intl.NumberFormat(undefined, { style: 'currency', currency: code });
  const digits = twoDecimalOverrides.has(code) ? 2 : formatter.resolvedOptions().maximumFractionDigits;
  const divisor = 10 ** digits;
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency: code, minimumFractionDigits: amount % divisor ? digits : 0, maximumFractionDigits: digits,
  }).format(amount / divisor);
}

export function checkoutSubtotal(lines) {
  const currency = lines[0]?.rate?.currency;
  if (!currency || lines.some(({ rate }) => rate?.currency !== currency)) return null;
  const subtotal = lines.reduce((amount, { rate, quantity }) => amount + rate.amount * quantity, 0);
  return Number.isSafeInteger(subtotal) ? { currency, subtotal } : null;
}
