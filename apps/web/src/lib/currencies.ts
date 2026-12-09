import currencies from "../../../../fixtures/validation/currencies.json" with { type: "json" }

/**
 * Active ISO 4217 currencies and their minor units, from the one committed source
 * (`fixtures/validation/currencies.json`), which the API also loads (`octopus/platform/currencies.py`).
 */
export const CURRENCIES: readonly { code: string; minor_units: number }[] = currencies

export const MINOR_UNITS: ReadonlyMap<string, number> = new Map(currencies.map((c) => [c.code, c.minor_units]))

/** ISO 4217 codes in the committed order, for currency pickers (constraint allowlists, money values). */
export const CURRENCY_CODES: readonly string[] = currencies.map((c) => c.code)
