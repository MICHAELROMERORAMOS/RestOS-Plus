export const CURRENCY_OPTIONS = [
  { code: 'EUR', name: 'Euro', locale: 'es-ES' },
  { code: 'COP', name: 'Peso colombiano', locale: 'es-CO' },
  { code: 'USD', name: 'Dólar estadounidense', locale: 'en-US' },
  { code: 'GBP', name: 'Libra esterlina', locale: 'en-GB' },
  { code: 'CAD', name: 'Dólar canadiense', locale: 'en-CA' },
  { code: 'MXN', name: 'Peso mexicano', locale: 'es-MX' },
  { code: 'BRL', name: 'Real brasileño', locale: 'pt-BR' },
  { code: 'ARS', name: 'Peso argentino', locale: 'es-AR' },
  { code: 'CLP', name: 'Peso chileno', locale: 'es-CL' },
  { code: 'PEN', name: 'Sol peruano', locale: 'es-PE' },
]

const currencyByCode = new Map(CURRENCY_OPTIONS.map((currency) => [currency.code, currency]))

const formatters = new Map()

export function currencyInfo(code) {
  const normalized = String(code || '').trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(normalized)) return null
  return currencyByCode.get(normalized) || { code: normalized, name: normalized, locale: 'es' }
}

export function createMoneyFormatter(code) {
  const currency = currencyInfo(code)
  if (!currency) return null
  if (!formatters.has(currency.code)) {
    const pesos = ['COP', 'CLP'].includes(currency.code)
    formatters.set(currency.code, new Intl.NumberFormat(currency.locale, {
      style: 'currency',
      currency: currency.code,
      currencyDisplay: 'symbol',
      ...(pesos ? { minimumFractionDigits: 0, maximumFractionDigits: 2 } : {}),
    }))
  }
  return formatters.get(currency.code)
}

export function formatMoneyValue(value, code) {
  const amount = Number(value ?? 0)
  if (!Number.isFinite(amount)) return '—'
  return createMoneyFormatter(code)?.format(amount) ?? '—'
}
