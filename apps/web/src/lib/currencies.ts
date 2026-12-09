import currencies from "../../../../fixtures/validation/currencies.json" with { type: "json" }

/**
 * Active ISO 4217 currencies and their minor units, from the one committed source
 * (`fixtures/validation/currencies.json`), which the API also loads (`octopus/platform/currencies.py`).
 */
export const CURRENCIES: readonly { code: string; minor_units: number }[] = currencies

export const MINOR_UNITS: ReadonlyMap<string, number> = new Map(currencies.map((c) => [c.code, c.minor_units]))

/** ISO 4217 codes in the committed order, for currency pickers (constraint allowlists, money values). */
export const CURRENCY_CODES: readonly string[] = currencies.map((c) => c.code)

const moneyFormats = new Map<number, Intl.NumberFormat>()

/**
 * Display text for a canonical money value, e.g. ("1250000", "CHF") → "1,250,000.00 CHF" (locale grouping).
 * Display only: the stored amount is never changed. The decimal string is formatted exactly (no float
 * conversion), padded to the currency's minor units from the committed list.
 */
export function formatMoney(amount: string, currency: string): string {
  const units = MINOR_UNITS.get(currency) ?? 2
  let format = moneyFormats.get(units)
  if (!format) {
    format = new Intl.NumberFormat(undefined, { minimumFractionDigits: units, maximumFractionDigits: Math.max(units, 20) })
    moneyFormats.set(units, format)
  }
  return `${format.format(amount as `${number}`)} ${currency}`
}
