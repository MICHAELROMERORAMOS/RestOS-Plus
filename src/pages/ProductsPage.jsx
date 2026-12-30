import ModalFrame from '../components/ModalFrame.jsx'
import { Feedback } from '../components/Feedback.jsx'
import { showMessage, askConfirmation, notify } from '../lib/userFeedback.js'
import React, { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../context/AuthContext.jsx'
import { useRestaurant } from '../context/RestaurantContext.jsx'
import { createMenuCategory, loadCompanyMasterCatalog, loadDirectProductMasterConfig, saveMenuProduct } from '../services/menuService.js'
import {
  PREPARATION_STATION_OPTIONS,
  preparationStationDisplay,
  preparationStationMeta,
} from '../config/stations.js'

const INVENTORY_UNITS = [
  { value: 'unidad', label: 'Unidad' },
  { value: 'g', label: 'Gramo (g)' },
  { value: 'kg', label: 'Kilogramo (kg)' },
  { value: 'ml', label: 'Mililitro (ml)' },
  { value: 'l', label: 'Litro (l)' },
  { value: 'porcion', label: 'Porción' },
]

const emptyProduct = {
  id: null,
  name: '',
  description: '',
  price: '',
  taxRate: '0',
  sku: '',
  categoryId: '',
  station: 'kitchen',
  inventoryMode: 'none',
  directInventory: false,
  inventoryUnit: 'unidad',
  inventoryAverageCost: '',
  inventoryMinStock: '',
  inventoryMaxStock: '',
  inventoryOpeningStock: '',
  currentStock: null,
  allergens: [],
  active: true,
  locationSettings: {},
}

export default function ProductsPage() {
  const auth = useAuth()
  const {
    locations,
    companyCurrency: currencyCode,
    formatMoney,
    refreshMenu,
  } = useRestaurant()

  const restaurantId = auth.userContext?.membership?.restaurant_id || null
  const canManageCatalog = auth.can('products.catalog.manage')
  const canAssignBranches = auth.can('products.branch.assign')
  const canManage = canManageCatalog && canAssignBranches
  const canManageInventory = auth.can('inventory.manage')

  const [showProduct, setShowProduct] = useState(false)
  const [form, setForm] = useState(emptyProduct)
  const [categoryName, setCategoryName] = useState('')
  const [saving, setSaving] = useState(false)
  const [products, setProducts] = useState([])
  const [menuCategories, setMenuCategories] = useState([])
  const [allergenCatalog, setAllergenCatalog] = useState([])
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState('')

  async function refreshCatalog() {
    if (auth.isDesignMode || !restaurantId) {
      setProducts([])
      setMenuCategories([])
      setAllergenCatalog([])
      setCatalogLoading(false)
      return
    }

    setCatalogLoading(true)
    setCatalogError('')
    try {
      const catalog = await loadCompanyMasterCatalog(restaurantId)
      setProducts(catalog.products || [])
      setMenuCategories(catalog.categories || [])
      setAllergenCatalog(catalog.allergenCatalog || [])
    } catch (error) {
      setCatalogError(error?.message || 'No se pudo cargar el catálogo maestro.')
    } finally {
      setCatalogLoading(false)
    }
  }

  useEffect(() => {
    refreshCatalog()
  }, [restaurantId, auth.isDesignMode])

  const activeCategories = useMemo(
    () => menuCategories
      .filter((category) => category.active !== false)
      .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0) || a.name.localeCompare(b.name)),
    [menuCategories],
  )

  const stationTypes = PREPARATION_STATION_OPTIONS

  function openNewProduct() {
    if (!canManage) return
    setForm({
      ...emptyProduct,
      categoryId: activeCategories[0]?.id || '',
      locationSettings: Object.fromEntries(
        (locations || []).map((location) => [
          String(location.id),
          { active: true, priceOverride: '' },
        ]),
      ),
    })
    setShowProduct(true)
  }

  async function openEditProduct(product) {
    if (!canManage) return

    let directConfig = null
    if (product.inventoryMode === 'direct' && canManageInventory && restaurantId) {
      try {
        const configs = await loadDirectProductMasterConfig(restaurantId, [product.id])
        directConfig = configs[String(product.id)] || null
      } catch (error) {
        showMessage(error?.message || 'No se pudieron cargar los datos de inventario de este producto.')
        return
      }
    }

    setForm({
      id: product.id,
      name: product.name || '',
      description: product.description || '',
      price: String(product.basePrice ?? product.price ?? ''),
      taxRate: String(product.taxRate ?? 0),
      sku: product.sku || '',
      categoryId: product.categoryId || '',
      station: product.station || 'kitchen',
      inventoryMode: product.inventoryMode || (product.trackInventory ? 'recipe' : 'none'),
      directInventory: product.inventoryMode === 'direct',
      inventoryUnit: directConfig?.unit || 'unidad',
      inventoryAverageCost: String(directConfig?.averageCost ?? ''),
      inventoryMinStock: String(directConfig?.minStock ?? ''),
      inventoryMaxStock: directConfig?.maxStock == null ? '' : String(directConfig.maxStock),
      inventoryOpeningStock: '',
      currentStock: null,
      allergens: (product.allergens || []).map((allergen) => ({
        allergenId: allergen.allergenId,
        level: allergen.level === 'may_contain' ? 'may_contain' : 'contains',
        subtypeIds: Array.isArray(allergen.subtypeIds)
          ? allergen.subtypeIds
          : (allergen.subtypes || []).map((subtype) => subtype.id),
      })),
      active: product.active !== false,
      locationSettings: Object.fromEntries(
        (locations || []).map((location) => {
          const config = product.locationAvailability?.[String(location.id)]
          return [
            String(location.id),
            {
              active: config?.active === true,
              priceOverride: config?.priceOverride == null ? '' : String(config.priceOverride),
            },
          ]
        }),
      ),
    })
    setShowProduct(true)
  }

  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  function updateLocationSetting(locationId, patch) {
    const key = String(locationId)
    setForm((current) => ({
      ...current,
      locationSettings: {
        ...(current.locationSettings || {}),
        [key]: {
          active: false,
          priceOverride: '',
          ...(current.locationSettings?.[key] || {}),
          ...patch,
        },
      },
    }))
  }

  function setAllLocationsActive(active) {
    setForm((current) => ({
      ...current,
      locationSettings: Object.fromEntries(
        (locations || []).map((location) => {
          const key = String(location.id)
          return [
            key,
            {
              active,
              priceOverride: current.locationSettings?.[key]?.priceOverride || '',
            },
          ]
        }),
      ),
    }))
  }

  function allergenSelection(allergenId) {
    return (form.allergens || []).find((item) => String(item.allergenId) === String(allergenId)) || null
  }

  function toggleAllergen(allergenId, enabled) {
    setForm((current) => {
      const existing = current.allergens || []
      if (!enabled) {
        return {
          ...current,
          allergens: existing.filter((item) => String(item.allergenId) !== String(allergenId)),
        }
      }

      if (existing.some((item) => String(item.allergenId) === String(allergenId))) return current
      return {
        ...current,
        allergens: [...existing, { allergenId, level: 'contains', subtypeIds: [] }],
      }
    })
  }

  function setAllergenLevel(allergenId, level) {
    setForm((current) => ({
      ...current,
      allergens: (current.allergens || []).map((item) => (
        String(item.allergenId) === String(allergenId)
          ? { ...item, level: level === 'may_contain' ? 'may_contain' : 'contains' }
          : item
      )),
    }))
  }

  function toggleAllergenSubtype(allergenId, subtypeId, enabled) {
    setForm((current) => ({
      ...current,
      allergens: (current.allergens || []).map((item) => {
        if (String(item.allergenId) !== String(allergenId)) return item
        const subtypeIds = Array.isArray(item.subtypeIds) ? item.subtypeIds : []
        const next = enabled
          ? Array.from(new Set([...subtypeIds, subtypeId]))
          : subtypeIds.filter((id) => String(id) !== String(subtypeId))
        return { ...item, subtypeIds: next }
      }),
    }))
  }

  async function addCategory(event) {
    event.preventDefault()
    const name = categoryName.trim()
    if (!name) return
    if (!restaurantId) return showMessage('No se encontró el restaurante activo.')

    setSaving(true)
    try {
      const category = await createMenuCategory(restaurantId, name, activeCategories.length)
      setCategoryName('')
      await refreshCatalog()
      setForm((current) => ({ ...current, categoryId: current.categoryId || category.id }))
    } catch (error) {
      showMessage(
        error?.code === '23505'
          ? 'Ya existe una categoría con ese nombre.'
          : (error?.message || 'No se pudo crear la categoría.'),
      )
    } finally {
      setSaving(false)
    }
  }

  async function saveProduct(event) {
    event.preventDefault()

    if (!restaurantId) {
      return showMessage('No se encontró la empresa activa.')
    }

    const price = Number(String(form.price).replace(',', '.'))
    const taxRate = Number(String(form.taxRate).replace(',', '.'))
    const inventoryAverageCost = Number(String(form.inventoryAverageCost || 0).replace(',', '.'))
    const inventoryMinStock = Number(String(form.inventoryMinStock || 0).replace(',', '.'))
    const inventoryMaxStock = form.inventoryMaxStock === ''
      ? null
      : Number(String(form.inventoryMaxStock).replace(',', '.'))
    const locationSettings = (locations || []).map((location) => {
      const config = form.locationSettings?.[String(location.id)] || {}
      const rawOverride = String(config.priceOverride ?? '').trim()
      const priceOverride = rawOverride === '' ? null : Number(rawOverride.replace(',', '.'))
      return {
        locationId: location.id,
        active: config.active === true,
        priceOverride,
      }
    })

    if (!form.name.trim()) return showMessage('Escribe el nombre del producto.')
    if (!Number.isFinite(price) || price < 0) return showMessage('Escribe un precio válido.')
    if (!Number.isFinite(taxRate) || taxRate < 0) return showMessage('La tasa de impuesto no es válida.')
    if (locationSettings.some((location) => (
      location.priceOverride != null
      && (!Number.isFinite(location.priceOverride) || location.priceOverride < 0)
    ))) {
      return showMessage('Revisa los precios específicos por sucursal.')
    }

    if (form.directInventory) {
      if (!canManageInventory) {
        return showMessage('Tu rol necesita permiso de inventario para vincular un producto directamente al stock.')
      }
      if (![inventoryAverageCost, inventoryMinStock].every((value) => Number.isFinite(value) && value >= 0)) {
        return showMessage('Revisa costo unitario y stock mínimo.')
      }
      if (inventoryMaxStock != null && (!Number.isFinite(inventoryMaxStock) || inventoryMaxStock < inventoryMinStock)) {
        return showMessage('El stock máximo no puede ser menor que el stock mínimo.')
      }
    }

    if (form.id && form.inventoryMode === 'recipe' && form.directInventory) {
      const replaceRecipe = await askConfirmation(
        'Este producto actualmente descuenta inventario mediante una receta.\n\nSi continúas, la receta será reemplazada por descuento directo de 1 unidad del producto. ¿Continuar?', { title: 'Cambiar método de inventario', confirmLabel: 'Reemplazar receta', tone: 'warning' })
      if (!replaceRecipe) return
    }

    if (form.id && form.inventoryMode === 'direct' && !form.directInventory) {
      const disableDirect = await askConfirmation(
        '¿Desactivar el descuento directo de inventario para este producto?\n\nLos movimientos históricos se conservarán, pero las próximas ventas dejarán de descontar este artículo hasta que configures otro método.', { title: 'Desactivar descuento de stock', confirmLabel: 'Desactivar', tone: 'warning' })
      if (!disableDirect) return
    }

    setSaving(true)
    try {
      await saveMenuProduct({
        productId: form.id,
        restaurantId,
        categoryId: form.categoryId || null,
        name: form.name,
        description: form.description,
        price,
        taxRate,
        sku: form.sku,
        station: form.station,
        directInventory: form.directInventory,
        inventoryUnit: form.inventoryUnit,
        inventoryAverageCost,
        inventoryMinStock,
        inventoryMaxStock,
        active: form.active,
        allergens: form.allergens,
        locationSettings,
      })

      await Promise.all([refreshCatalog(), refreshMenu()])
      setShowProduct(false)
      setForm(emptyProduct)
      notify('Producto guardado.')
    } catch (error) {
      showMessage(
        error?.code === '23505'
          ? 'El SKU ya está siendo utilizado por otro producto.'
          : (error?.message || 'No se pudo guardar el producto.'),
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="view active products-admin-view">
      <div className="hero products-admin-hero">
        <div>
          <span className="company-control-kicker">CONTROL CENTRAL · CATÁLOGO</span>
          <h2>Catálogo maestro</h2>
          <p>Crea cada producto una sola vez y decide en qué sucursales se vende, su precio y su zona de preparación.</p>
        </div>
        {canManage && (
          <button className="btn primary" onClick={openNewProduct} disabled={catalogLoading}>
            ＋ Producto
          </button>
        )}
      </div>

      {catalogError && <Feedback tone="error">{catalogError}</Feedback>}
      <div className="grid two">
        <div className="card">
          <div className="section-title">
            <div>
              <h3>Categorías</h3>
              <p className="muted">Agrupa el menú: comidas, bebidas, postres, etc.</p>
            </div>
            <span className="badge">{activeCategories.length}</span>
          </div>

          {canManage && (
            <form className="inline-create-form" onSubmit={addCategory}>
              <input
                value={categoryName}
                onChange={(event) => setCategoryName(event.target.value)}
                placeholder="Nueva categoría"
                disabled={saving}
              />
              <button className="btn" type="submit" disabled={saving || !categoryName.trim()}>
                ＋ Agregar
              </button>
            </form>
          )}

          <div className="list section-gap">
            {activeCategories.length ? activeCategories.map((category) => (
              <div className="row" key={category.id}>
                <b>{category.name}</b>
                <small>{products.filter((product) => product.categoryId === category.id).length} productos</small>
              </div>
            )) : <div className="empty-inline">Todavía no hay categorías.</div>}
          </div>
        </div>

        <div className="card">
          <div className="section-title">
            <div>
              <h3>Resumen del catálogo</h3>
              <p className="muted">Estado general del catálogo de toda la empresa.</p>
            </div>
          </div>
          <div className="list">
            <div className="row"><b>Productos registrados</b><strong>{products.length}</strong></div>
            <div className="row"><b>Activos globalmente</b><strong>{products.filter((product) => product.active).length}</strong></div>
            {stationTypes.map((station) => (
              <div className="row" key={station.value}>
                <b>{station.icon} {station.label}</b>
                <strong>{products.filter((product) => product.active && product.station === station.value).length}</strong>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card section-gap">
        <div className="section-title">
          <div>
            <h3>Lista de productos</h3>
            <p className="muted">Catálogo general de la empresa · las asignaciones se controlan por sucursal.</p>
          </div>
          <button className="btn" onClick={() => refreshCatalog()} disabled={catalogLoading}>↻ Actualizar</button>
        </div>

        {catalogLoading ? (
          <div className="empty-inline">Cargando catálogo…</div>
        ) : products.length ? (
          <div className="menu-product-list">
            {products.map((product) => (
              <article className={`menu-product-card ${product.active ? '' : 'inactive'}`} key={product.id}>
                <div className="menu-product-main">
                  <div className="menu-product-title">
                    <h4>{product.name}</h4>
                    {!product.active && <span className="badge">INACTIVO GLOBAL</span>}
                    {product.active && Object.values(product.locationAvailability || {}).filter((item) => item.active).length === 0 && <span className="badge">SIN SUCURSAL ASIGNADA</span>}
                  </div>
                  <small>
                    {product.category} · {preparationStationDisplay(product.station)} · {
                      Object.values(product.locationAvailability || {}).filter((item) => item.active).length
                    } sucursal(es)
                  </small>
                  {product.description && <p>{product.description}</p>}
                  {product.sku && <small>SKU: {product.sku}</small>}
                  {product.inventoryMode === 'direct' && <span className="badge ok-badge">Inventario directo</span>}
                  {product.inventoryMode === 'recipe' && <span className="badge">Por receta</span>}
                  {(product.allergens || []).length > 0 && (
                    <div className="menu-product-allergens">
                      {(product.allergens || []).some((item) => item.level === 'contains') && (
                        <span className="menu-allergen-summary contains">
                          <b>Contiene:</b>{' '}
                          {(product.allergens || [])
                            .filter((item) => item.level === 'contains')
                            .map((item) => `${item.icon || '⚠'} ${item.nameEs}`)
                            .join(' · ')}
                        </span>
                      )}
                      {(product.allergens || []).some((item) => item.level === 'may_contain') && (
                        <span className="menu-allergen-summary may-contain">
                          <b>Puede contener:</b>{' '}
                          {(product.allergens || [])
                            .filter((item) => item.level === 'may_contain')
                            .map((item) => `${item.icon || '⚠'} ${item.nameEs}`)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="menu-product-price-wrap">
                  <strong className="menu-product-price">{formatMoney(product.basePrice ?? product.price, currencyCode)}</strong>
                  <small>Precio general</small>
                </div>

                {canManage && (
                  <button
                    className="btn"
                    onClick={() => openEditProduct(product)}
                    disabled={product.inventoryMode === 'direct' && !canManageInventory}
                    title={product.inventoryMode === 'direct' && !canManageInventory ? 'Requiere permiso de inventario para editar un producto de stock directo' : ''}
                  >
                    Editar
                  </button>
                )}
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-block">Todavía no hay productos. Crea una categoría y registra el primer producto.</div>
        )}
      </div>

      {showProduct && (
        <ModalFrame className="modal open product-form-modal" onClick={() => !saving && setShowProduct(false)}>
          <form className="modal-card product-form-card" onSubmit={saveProduct} onClick={(event) => event.stopPropagation()}>
            <div className="section-title product-form-head">
              <div>
                <h3>{form.id ? 'Editar producto' : 'Nuevo producto'}</h3>
                <p className="muted">Datos que aparecerán en el menú y en las comandas.</p>
              </div>
              <button type="button" className="btn" disabled={saving} onClick={() => setShowProduct(false)}>×</button>
            </div>

            <div className="product-form-scroll">
              <div className="product-form-grid">
              <label className="wide">
                <span>Nombre *</span>
                <input value={form.name} onChange={(event) => updateField('name', event.target.value)} autoFocus />
              </label>

              <div className="product-choice-field wide">
                <span className="product-choice-label">Categoría</span>
                <div className="product-choice-buttons" role="group" aria-label="Categoría del producto">
                  <button
                    type="button"
                    className={`product-choice-btn ${form.categoryId === '' ? 'active' : ''}`}
                    aria-pressed={form.categoryId === ''}
                    onClick={() => updateField('categoryId', '')}
                  >
                    Sin categoría
                  </button>
                  {activeCategories.map((category) => (
                    <button
                      type="button"
                      key={category.id}
                      className={`product-choice-btn ${form.categoryId === category.id ? 'active' : ''}`}
                      aria-pressed={form.categoryId === category.id}
                      onClick={() => updateField('categoryId', category.id)}
                    >
                      {category.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="product-choice-field wide">
                <span className="product-choice-label">Preparación *</span>
                <div className="product-choice-buttons product-station-buttons" role="group" aria-label="Zona de preparación">
                  {stationTypes.map((station) => (
                    <button
                      type="button"
                      key={station.value}
                      className={`product-choice-btn station-choice-btn ${form.station === station.value ? 'active' : ''}`}
                      aria-pressed={form.station === station.value}
                      onClick={() => updateField('station', station.value)}
                    >
                      <span className="product-choice-icon">
                        {preparationStationMeta(station.value).icon}
                      </span>
                      {station.label}
                    </button>
                  ))}
                </div>
              </div>

              <label>
                <span>Precio ({currencyCode}) *</span>
                <input inputMode="decimal" value={form.price} onChange={(event) => updateField('price', event.target.value)} placeholder="0.00" />
              </label>

              <label>
                <span>Impuesto %</span>
                <input inputMode="decimal" value={form.taxRate} onChange={(event) => updateField('taxRate', event.target.value)} />
              </label>

              <label className="wide">
                <span>Descripción</span>
                <textarea value={form.description} onChange={(event) => updateField('description', event.target.value)} />
              </label>

              <label>
                <span>SKU / Código</span>
                <input value={form.sku} onChange={(event) => updateField('sku', event.target.value)} placeholder="Opcional" />
              </label>

              <section className="product-branches-section wide">
                <div className="product-branches-heading">
                  <div>
                    <span className="product-allergens-kicker">DISPONIBILIDAD POR SUCURSAL</span>
                    <h4>Sucursales donde se vende</h4>
                    <p>
                      El producto pertenece al catálogo general de la empresa. Aquí decides en qué sucursales aparece
                      y puedes asignar un precio diferente sin duplicar el producto.
                    </p>
                  </div>
                  <div className="product-branches-actions">
                    <button type="button" className="btn" onClick={() => setAllLocationsActive(true)}>Activar todas</button>
                    <button type="button" className="btn" onClick={() => setAllLocationsActive(false)}>Desactivar todas</button>
                  </div>
                </div>

                <div className="product-branch-list">
                  {(locations || []).map((location) => {
                    const config = form.locationSettings?.[String(location.id)] || {
                      active: false,
                      priceOverride: '',
                    }
                    return (
                      <div className={`product-branch-row ${config.active ? 'active' : ''}`} key={location.id}>
                        <label className="product-branch-toggle">
                          <input
                            type="checkbox"
                            checked={config.active === true}
                            onChange={(event) => updateLocationSetting(location.id, { active: event.target.checked })}
                          />
                          <span>
                            <b>{location.name}</b>
                            <small>{config.active ? 'Incluido en el menú de esta sucursal' : 'No se vende en esta sucursal'}</small>
                          </span>
                        </label>

                        <label className="product-branch-price">
                          <span>Precio específico ({location.currencyCode})</span>
                          <input
                            inputMode="decimal"
                            value={config.priceOverride ?? ''}
                            placeholder={`General: ${form.price || '0.00'}`}
                            disabled={config.active !== true}
                            onChange={(event) => updateLocationSetting(location.id, {
                              priceOverride: event.target.value,
                            })}
                          />
                          <small>Vacío = usa el importe general{location.currencyCode !== currencyCode ? ' sin convertir la moneda' : ''}.</small>
                        </label>
                      </div>
                    )
                  })}
                </div>

                {!(locations || []).length && (
                  <Feedback tone="warning">No hay sucursales disponibles para este usuario.</Feedback>
                )}
              </section>

              <section className="product-allergens-section wide">
                <div className="product-allergens-heading">
                  <div>
                    <span className="product-allergens-kicker">SEGURIDAD ALIMENTARIA</span>
                    <h4>Alérgenos del producto</h4>
                    <p>
                      Marca los alérgenos conocidos del producto y distingue entre presencia directa y posible contaminación cruzada.
                    </p>
                  </div>
                  <span className="badge">{(form.allergens || []).length} seleccionados</span>
                </div>

                <div className="product-allergen-legend">
                  <span className="contains">● Contiene</span>
                  <span className="may-contain">● Puede contener</span>
                </div>

                {allergenCatalog?.length ? (
                  <div className="product-allergen-grid">
                    {allergenCatalog.map((allergen) => {
                      const selected = allergenSelection(allergen.id)
                      const subtypeIds = selected?.subtypeIds || []

                      return (
                        <article
                          className={`product-allergen-card ${selected ? `selected ${selected.level}` : ''}`}
                          key={allergen.id}
                        >
                          <div className="product-allergen-card-top">
                            <label className="product-allergen-toggle">
                              <input
                                type="checkbox"
                                checked={Boolean(selected)}
                                onChange={(event) => toggleAllergen(allergen.id, event.target.checked)}
                              />
                              <span className="product-allergen-icon" aria-hidden="true">{allergen.icon || '⚠'}</span>
                              <span className="product-allergen-name">
                                <b>{allergen.nameEs}</b>
                                <small>{allergen.nameEn}</small>
                              </span>
                            </label>

                            {selected && (
                              <div className="product-allergen-level" role="group" aria-label={`Nivel de riesgo para ${allergen.nameEs}`}>
                                <button
                                  type="button"
                                  className={selected.level === 'contains' ? 'active contains' : ''}
                                  onClick={() => setAllergenLevel(allergen.id, 'contains')}
                                >
                                  Contiene
                                </button>
                                <button
                                  type="button"
                                  className={selected.level === 'may_contain' ? 'active may-contain' : ''}
                                  onClick={() => setAllergenLevel(allergen.id, 'may_contain')}
                                >
                                  Puede contener
                                </button>
                              </div>
                            )}
                          </div>

                          {selected && (allergen.subtypes || []).length > 0 && (
                            <div className="product-allergen-subtypes">
                              <span>Especificar tipo (opcional)</span>
                              <div>
                                {(allergen.subtypes || []).map((subtype) => (
                                  <label
                                    className={subtypeIds.some((id) => String(id) === String(subtype.id)) ? 'selected' : ''}
                                    key={subtype.id}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={subtypeIds.some((id) => String(id) === String(subtype.id))}
                                      onChange={(event) => toggleAllergenSubtype(
                                        allergen.id,
                                        subtype.id,
                                        event.target.checked,
                                      )}
                                    />
                                    <span>{subtype.nameEs}</span>
                                  </label>
                                ))}
                              </div>
                            </div>
                          )}
                        </article>
                      )
                    })}
                  </div>
                ) : (
                  <Feedback tone="warning">
                    El catálogo de alérgenos no está disponible. Actualiza el menú antes de guardar cambios de seguridad alimentaria.
                  </Feedback>
                )}

                <div className="product-allergen-note">
                  <b>Importante:</b> esta información debe mantenerse de acuerdo con la receta, etiquetas de proveedores y procesos reales de cocina.
                  “Puede contener” no sustituye los controles de contaminación cruzada.
                </div>
              </section>

              <div className="product-direct-inventory wide">
                <label className="toggle-row product-direct-inventory-toggle">
                  <span>
                    <b>Descontar directamente del inventario</b>
                    <small>
                      Actívalo para productos que se venden tal como se compran: bebidas, botellas, paquetes, postres empacados, etc.
                      Cada unidad vendida descontará 1 unidad de este artículo.
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    checked={form.directInventory}
                    disabled={!canManageInventory}
                    onChange={(event) => updateField('directInventory', event.target.checked)}
                  />
                </label>

                {!canManageInventory && (
                  <Feedback tone="warning">Tu rol puede administrar productos, pero necesita permiso de inventario para crear stock directo.</Feedback>
                )}

                {form.inventoryMode === 'recipe' && !form.directInventory && (
                  <Feedback tone="info">Este producto actualmente descuenta inventario mediante <b>receta</b>. La receta se administra desde Inventario.</Feedback>
                )}

                {form.directInventory && (
                  <div className="product-direct-inventory-fields">
                    <div className="product-direct-inventory-head">
                      <div>
                        <b>Artículo de inventario vinculado</b>
                        <small>Se creará automáticamente con el mismo nombre y SKU del producto.</small>
                      </div>
                      <span className="badge">Configuración maestra</span>
                    </div>

                    <label>
                      <span>Unidad base *</span>
                      <select value={form.inventoryUnit} onChange={(event) => updateField('inventoryUnit', event.target.value)}>
                        {INVENTORY_UNITS.map((unit) => <option key={unit.value} value={unit.value}>{unit.label}</option>)}
                      </select>
                    </label>

                    <label>
                      <span>Costo unitario / compra ({currencyCode})</span>
                      <input
                        inputMode="decimal"
                        value={form.inventoryAverageCost}
                        onChange={(event) => updateField('inventoryAverageCost', event.target.value)}
                        placeholder="0.00"
                      />
                    </label>

                    <label>
                      <span>Stock mínimo</span>
                      <input
                        inputMode="decimal"
                        value={form.inventoryMinStock}
                        onChange={(event) => updateField('inventoryMinStock', event.target.value)}
                        placeholder="0"
                      />
                    </label>

                    <label>
                      <span>Stock máximo</span>
                      <input
                        inputMode="decimal"
                        value={form.inventoryMaxStock}
                        onChange={(event) => updateField('inventoryMaxStock', event.target.value)}
                        placeholder="Opcional"
                      />
                    </label>

                    <Feedback tone="info">
                      <b>El stock físico no se define aquí.</b> Las existencias se registran y controlan por sucursal desde Inventario. El costo y los límites son datos maestros del artículo.
                    </Feedback>
                  </div>
                )}
              </div>

              <label className="toggle-row wide">
                <span>
                  <b>Producto activo en la empresa</b>
                  <small>Si lo desactivas aquí, quedará oculto en todas las sucursales aunque estén marcadas arriba.</small>
                </span>
                <input type="checkbox" checked={form.active} onChange={(event) => updateField('active', event.target.checked)} />
              </label>
              </div>
            </div>

            <div className="product-form-footer">
              <button className="btn primary full" type="submit" disabled={saving}>
                {saving ? 'Guardando…' : 'Guardar producto'}
              </button>
            </div>
          </form>
        </ModalFrame>
      )}
    </section>
  )
}
