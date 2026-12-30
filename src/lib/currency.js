import { currencyInfo } from '../../supabase/functions/_shared/money.js'
export { CURRENCY_OPTIONS, createMoneyFormatter, currencyInfo, formatMoneyValue } from '../../supabase/functions/_shared/money.js'

export function withCurrency(location, row) {
  if (!location || !row || row.location_id !== location.id) return location
  const code = currencyInfo(row.currency_code)?.code
  if (!code || !Number.isInteger(row.revision) || row.revision <= (location.currencyRevision || 0)) return location
  return { ...location, currencyCode: code, currencyRevision: row.revision }
}

export function mergeCurrencyRows(current, incoming) {
  const previous = new Map(current.map(location => [location.id, location]))
  return incoming.map(location => {
    const old = previous.get(location.id)
    return old?.restaurantId === location.restaurantId && old?.currencyRevision > location.currencyRevision
      ? { ...location, currencyCode: old.currencyCode, currencyRevision: old.currencyRevision }
      : location
  })
}
