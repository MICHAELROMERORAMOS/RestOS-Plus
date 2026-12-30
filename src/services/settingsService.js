import { isSupabaseConfigured, supabase } from '../lib/supabase.js'

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase no está disponible en este entorno.')
  }
  return supabase
}

export async function loadRestaurantSettings(restaurantId) {
  const client = requireSupabase()

  const { data, error } = await client
    .from('restaurant_settings')
    .select('restaurant_id,currency_code,default_service_mode,default_payment_timing,pager_enabled,separate_kitchen_bar,allow_individual_item_ready,tax_inclusive,service_charge_pct,allow_split_bill,allow_merge_tables,allow_table_transfer,block_insufficient_inventory,extra,updated_at')
    .eq('restaurant_id', restaurantId)
    .maybeSingle()

  if (error) throw error
  return data || null
}

export async function saveRestaurantCurrency(restaurantId, currencyCode) {
  const client = requireSupabase()
  const code = String(currencyCode || '').trim().toUpperCase()

  if (!/^[A-Z]{3}$/.test(code)) {
    throw new Error('Código de moneda inválido.')
  }

  const { data, error } = await client
    .from('restaurant_settings')
    .upsert({
      restaurant_id: restaurantId,
      currency_code: code,
    }, {
      onConflict: 'restaurant_id',
    })
    .select('restaurant_id,currency_code,updated_at')
    .single()

  if (error) throw error
  return data
}

export async function saveInventoryStockControl(restaurantId, enabled) {
  const client = requireSupabase()
  const { data, error } = await client
    .from('restaurant_settings')
    .upsert({
      restaurant_id: restaurantId,
      block_insufficient_inventory: Boolean(enabled),
    }, {
      onConflict: 'restaurant_id',
    })
    .select('restaurant_id,block_insufficient_inventory,updated_at')
    .single()

  if (error) throw error
  return data
}


export async function saveOperationalBehaviorSettings(restaurantId, {
  pagerEnabled,
  separateKitchenBar,
  allowIndividualItemReady,
}) {
  const client = requireSupabase()
  const { data, error } = await client
    .from('restaurant_settings')
    .upsert({
      restaurant_id: restaurantId,
      pager_enabled: Boolean(pagerEnabled),
      separate_kitchen_bar: Boolean(separateKitchenBar),
      allow_individual_item_ready: Boolean(allowIndividualItemReady),
    }, {
      onConflict: 'restaurant_id',
    })
    .select('restaurant_id,pager_enabled,separate_kitchen_bar,allow_individual_item_ready,updated_at')
    .single()

  if (error) throw error
  return data
}

// Compare the previous JSON so concurrent edits cannot overwrite other settings.
export async function saveAppearance(restaurantId, previous, extra) {
  const table = requireSupabase().from('restaurant_settings')
  const request = previous === undefined
    ? table.insert({restaurant_id: restaurantId, extra})
    : table.update({extra}).eq('restaurant_id', restaurantId)
  if (previous === null) request.is('extra', null)
  else if (previous !== undefined) request.eq('extra', JSON.stringify(previous))
  const {data, error} = await request.select('restaurant_id,extra').maybeSingle()
  if (error?.code === '23505' || (!error && !data)) throw Error('La configuración cambió. Recarga antes de guardar.')
  if (error) throw Error('No se pudo guardar. Revisa la conexión y tus permisos e intenta de nuevo.')
  return data
}
