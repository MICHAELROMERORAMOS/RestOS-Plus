import { HomeButton } from '../components/layout/TerminalHome.jsx'
import { isAndroidTerminal, orderHome, searchKey } from '../lib/androidClient.js'
import { TerminalIcon, useTerminalBack } from '../components/layout/Terminal.jsx'
import { preparationStationLabel } from '../config/stations.js'
import ModalFrame from '../components/ModalFrame.jsx'
import { Feedback } from '../components/Feedback.jsx'
import { showMessage, askConfirmation, notify } from '../lib/userFeedback.js'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import './OrderPageCompact.css'
import SplitBillModal from '../components/payments/SplitBillModal.jsx'
import PaymentMethodPicker, { paymentMethodLabel } from '../components/payments/PaymentMethodPicker.jsx'
import DeliveryCourierSelector, {
  EMPTY_DELIVERY_COURIER,
  validateDeliveryCourierForm,
} from '../components/delivery/DeliveryCourierSelector.jsx'
import OrderAllergySelector, {
  normalizeOrderAllergySelection,
} from '../components/orders/OrderAllergySelector.jsx'
import InvoiceCustomerFields, {
  invoiceCustomerFromOrders,
  validateInvoiceCustomer,
} from '../components/payments/InvoiceCustomerFields.jsx'
import { useRestaurant, orderBalance, orderHasInvoice, orderPaidTotal, orderTotal } from '../context/RestaurantContext.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { quickServiceIdentity } from '../lib/quickOrderIdentity.js'
import {
  consumeAccountVoidAuthorization,
  createKitchenVoidRequest,
  listMyKitchenVoidRequests,
  requestAccountVoidAuthorization,
  sendAccountVoidConfirmation,
} from '../services/voidAuthorizationService.js'
import {
  assignDeliveryCourier,
  listDeliveryCouriers,
  saveDeliveryCourier,
} from '../services/deliveryCourierService.js'

const roundStatus = (round) => {
  const items = round.items.filter((item) => !item.voided)
  if (!items.length) return 'ANULADA'
  if (items.every((item) => item.prepStatus === 'delivered')) return 'ENTREGADA'
  if (items.every((item) => ['ready', 'delivered'].includes(item.prepStatus))) return 'LISTA'
  if (items.some((item) => item.prepStatus === 'preparing')) return 'PREPARANDO'
  return 'ENVIADA'
}

const availabilityLabel = {
  free: 'LIBRE',
  reserved: 'RESERVADA',
  occupied: 'OCUPADA',
  unavailable: 'NO DISPONIBLE',
}

const availabilityIcon = {
  free: '🟢',
  reserved: '🟡',
  occupied: '🔴',
  unavailable: '⚫',
}

function sentItemAllergyNotice(item) {
  const context = item?.allergyContext || {}
  const declared = Array.isArray(context.declared) ? context.declared : []
  const conflicts = Array.isArray(context.conflicts) ? context.conflicts : []

  if (!declared.length) return null

  const direct = conflicts.filter((conflict) => conflict.productLevel === 'contains')
  const possible = conflicts.filter((conflict) => conflict.productLevel === 'may_contain')
  const names = (items) => items.map((item) => item.nameEs || 'Alérgeno').join(' · ')

  if (direct.length) {
    return {
      level: 'contains',
      text: `🚨 CONFLICTO: CONTIENE ${names(direct)}`,
    }
  }

  if (possible.length) {
    return {
      level: 'may_contain',
      text: `⚠ PUEDE CONTENER ${names(possible)}`,
    }
  }

  return {
    level: 'declared',
    text: `⚠ Pedido con alergia declarada: ${names(declared)}`,
  }
}

export default function OrderPage({ onNavigate }) {
  const restaurant = useRestaurant()
  const auth = useAuth()
  const canCharge = auth.can('payments.create')
  const canRequestUnpaidVoid = auth.can('orders.void.request_unpaid')
  const canVoidPartialAccount = auth.can('orders.account_void.authorized')
  const restaurantId = auth.userContext?.membership?.restaurant_id || null
  const {
    products, formatMoney, orderMode, currentTableId, currentOrderId, currentOrder, currentDelivery, draft,
    allergenCatalog, orderAllergies, saveCurrentOrderAllergies,
    pager, setPager, quickCustomerName, setQuickCustomerName, setOrderMode,
    updateQuickOrderIdentity, addProduct, changeDraftQuantity, removeDraft, updateDraftNote, sendDraft,
    voidPaidTableAccount, voidRequestsVersion,
    markRoundDelivered, transferCurrentTable, joinTable, recordPayments, state,
    refreshOperationalOrdersByIds, activeLocation,
    tableLabel: getTableLabel, getTableTransferStatus, inventoryAvailability,
  } = restaurant
  const terminal = isAndroidTerminal()
  const [review, setReview] = useState(false)
  const [options, setOptions] = useState(false)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [online, setOnline] = useState(() => navigator.onLine !== false)
  const cartScroll = useRef(null)
  const menuScroll = useRef(null)
  const [category, setCategory] = useState('all')
  const [search, setSearch] = useState('')
  const [noteLine, setNoteLine] = useState(null)
  const [noteText, setNoteText] = useState('')
  const [showAllergyModal, setShowAllergyModal] = useState(false)
  const [allergyDraft, setAllergyDraft] = useState([])
  const [allergySaving, setAllergySaving] = useState(false)
  const [tableAction, setTableAction] = useState(null)
  const [targetZoneId, setTargetZoneId] = useState('')
  const [targetTableId, setTargetTableId] = useState('')
  const [showCharge, setShowCharge] = useState(false)
  const [showSplit, setShowSplit] = useState(false)
  const [chargeAmount, setChargeAmount] = useState('')
  const [chargeMethod, setChargeMethod] = useState('card')
  const [chargeInvoiceCustomer, setChargeInvoiceCustomer] = useState(() => invoiceCustomerFromOrders([]))
  const [chargeBusy, setChargeBusy] = useState(false)
  const [deliveryCouriers, setDeliveryCouriers] = useState([])
  const [deliveryCourierMode, setDeliveryCourierMode] = useState('existing')
  const [deliveryCourierId, setDeliveryCourierId] = useState('')
  const [newDeliveryCourier, setNewDeliveryCourier] = useState(EMPTY_DELIVERY_COURIER)
  const [deliveryCourierLoading, setDeliveryCourierLoading] = useState(false)
  const [deliveryCourierError, setDeliveryCourierError] = useState('')
  const [quickIdentitySaving, setQuickIdentitySaving] = useState(false)
  const [showQuickIdentitySetup, setShowQuickIdentitySetup] = useState(false)
  const [showDeliveryDetails, setShowDeliveryDetails] = useState(false)
  const [myVoidRequests, setMyVoidRequests] = useState([])
  const [showUnpaidVoidRequest, setShowUnpaidVoidRequest] = useState(false)
  const [unpaidVoidSelected, setUnpaidVoidSelected] = useState({})
  const [unpaidVoidReason, setUnpaidVoidReason] = useState('')
  const [unpaidVoidBusy, setUnpaidVoidBusy] = useState(false)

  const [showAccountVoid, setShowAccountVoid] = useState(false)
  const [accountVoidReason, setAccountVoidReason] = useState('')
  const [accountVoidRequestId, setAccountVoidRequestId] = useState(null)
  const [accountVoidCode, setAccountVoidCode] = useState('')
  const [accountVoidExpiresAt, setAccountVoidExpiresAt] = useState(null)
  const [accountVoidBusy, setAccountVoidBusy] = useState(false)
  const tableAccountLifecycleRef = useRef(null)
  const quickAccountLifecycleRef = useRef(null)
  const deliveryAccountLifecycleRef = useRef(null)

  useEffect(() => {
    if (!terminal) return
    const update = () => setOnline(navigator.onLine !== false)
    window.addEventListener('online',update)
    window.addEventListener('offline',update)
    return () => {
      window.removeEventListener('online',update)
      window.removeEventListener('offline',update)
    }
  }, [terminal])
  useEffect(() => {
    if (terminal && menuScroll.current) menuScroll.current.scrollTop = 0
  }, [category, search, terminal])
  const quantities = useMemo(() => {
    const result = new Map()
    for (const line of draft) result.set(line.productId, (result.get(line.productId) || 0) + line.quantity)
    return result
  }, [draft])
  const units = draft.reduce((n,line) => n + line.quantity, 0)
  async function leaveOrder() {
    if (sendingRef.current) return
    if (draft.length && !await askConfirmation('Quedan productos sin enviar a preparación. ¿Volver al listado y continuar el pedido más tarde?', {
      title:'Pedido sin enviar', confirmLabel:'Volver al listado', cancelLabel:'Seguir aquí',
    })) return
    onNavigate(orderHome(orderMode))
  }
  function returnFromOrder() {
    if (sendingRef.current) return true
    if (noteLine) { setNoteLine(null); return true }
    if (tableAction) { closeTableSelector(); return true }
    if (review && !window.matchMedia('(min-width: 760px) and (min-height: 480px)').matches) {
      setReview(false)
    } else void leaveOrder()
    return true
  }
  useTerminalBack(terminal,returnFromOrder)

  const categoryOptions = useMemo(
    () => Array.from(new Set(
      products
        .filter((product) => product.available !== false)
        .map((product) => product.category || 'Sin categoría'),
    )).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' })),
    [products],
  )

  const filteredProducts = useMemo(() => products.filter((product) => (
    product.available !== false
    && (category === 'all' || (product.category || 'Sin categoría') === category)
    && searchKey(product.name).includes(searchKey(search))
  )), [products, category, search])

  const selectedAllergyDetails = useMemo(() => (
    normalizeOrderAllergySelection(orderAllergies).map((selection) => {
      const allergen = (allergenCatalog || []).find((candidate) => (
        String(candidate.id) === String(selection.allergenId)
      ))
      return allergen ? { ...allergen, subtypeIds: selection.subtypeIds } : null
    }).filter(Boolean)
  ), [orderAllergies, allergenCatalog])

  const declaredAllergyLabel = selectedAllergyDetails
    .map((allergen) => allergen.nameEs)
    .join(' · ')

  const inventoryOrderState = useMemo(() => {
    const availabilityByProduct = inventoryAvailability?.byProduct || {}
    const ingredientUsage = new Map()
    const ingredientStock = new Map()

    Object.values(availabilityByProduct).forEach((availability) => {
      ;(availability.ingredients || []).forEach((ingredient) => {
        ingredientStock.set(
          String(ingredient.inventoryItemId),
          Number(ingredient.availableQuantity || 0),
        )
      })
    })

    draft.forEach((line) => {
      const availability = availabilityByProduct[String(line.productId)]
      if (!availability?.hasRecipe) return

      ;(availability.ingredients || []).forEach((ingredient) => {
        const key = String(ingredient.inventoryItemId)
        const used = Number(ingredient.quantityRequired || 0) * Number(line.quantity || 0)
        ingredientUsage.set(key, (ingredientUsage.get(key) || 0) + used)
      })
    })

    const byProduct = {}
    products.forEach((product) => {
      const availability = availabilityByProduct[String(product.id)]
      const ingredients = availability?.ingredients || []
      const controlled = Boolean(
        availability?.trackInventory
        && availability?.hasRecipe
        && ingredients.length,
      )

      if (!controlled) {
        byProduct[String(product.id)] = {
          controlled: false,
          remaining: null,
          blocked: false,
        }
        return
      }

      const remaining = Math.max(0, Math.floor(Math.min(...ingredients.map((ingredient) => {
        const key = String(ingredient.inventoryItemId)
        const available = Number(ingredient.availableQuantity || 0)
        const reservedInDraft = Number(ingredientUsage.get(key) || 0)
        const required = Number(ingredient.quantityRequired || 0)
        return required > 0 ? ((available - reservedInDraft) / required) + 1e-9 : 0
      }))))

      byProduct[String(product.id)] = {
        controlled: true,
        remaining,
        blocked: inventoryAvailability?.enforcementEnabled !== false && remaining < 1,
      }
    })

    const draftExceedsStock = Array.from(ingredientUsage.entries()).some(([key, used]) => (
      used > Number(ingredientStock.get(key) || 0) + 1e-6
    ))

    return { byProduct, draftExceedsStock }
  }, [products, draft, inventoryAvailability])

  const inventoryControlEnabled = inventoryAvailability?.enforcementEnabled !== false
  const draftInventoryBlocked = inventoryControlEnabled && inventoryOrderState.draftExceedsStock

  function inventoryStateFor(productId) {
    return inventoryOrderState.byProduct[String(productId)] || {
      controlled: false,
      remaining: null,
      blocked: false,
    }
  }

  function allergyStatusForProduct(productOrId) {
    const product = typeof productOrId === 'object'
      ? productOrId
      : products.find((candidate) => String(candidate.id) === String(productOrId))

    if (!product || !orderAllergies.length) {
      return { level: 'none', conflicts: [] }
    }

    const selectedIds = new Set(orderAllergies.map((item) => String(item.allergenId)))
    const conflicts = (product.allergens || [])
      .filter((item) => selectedIds.has(String(item.allergenId)))
      .map((item) => {
        const catalogItem = (allergenCatalog || []).find((candidate) => (
          String(candidate.id) === String(item.allergenId)
        ))
        return {
          ...item,
          nameEs: catalogItem?.nameEs || item.nameEs || 'Alérgeno',
          icon: catalogItem?.icon || item.icon || '⚠',
        }
      })

    if (conflicts.some((item) => item.level === 'contains')) {
      return { level: 'contains', conflicts }
    }
    if (conflicts.length) {
      return { level: 'may_contain', conflicts }
    }
    return { level: 'declared', conflicts: [] }
  }

  function conflictNames(status) {
    return status.conflicts.map((item) => item.nameEs).join(' · ')
  }

  async function confirmProductAllergyConflict(product) {
    const status = allergyStatusForProduct(product)
    if (!status.conflicts.length) return true

    const direct = status.conflicts.filter((item) => item.level === 'contains')
    const possible = status.conflicts.filter((item) => item.level === 'may_contain')
    const parts = []

    if (direct.length) {
      parts.push(`Este producto está registrado como CONTIENE: ${direct.map((item) => item.nameEs).join(', ')}.`)
    }
    if (possible.length) {
      parts.push(`Este producto está registrado como PUEDE CONTENER: ${possible.map((item) => item.nameEs).join(', ')}.`)
    }

    return await askConfirmation(
      `El cliente declaró: ${declaredAllergyLabel || 'alergias registradas'}.\n${parts.join('\n')}\n\n¿Agregar el producto de todas formas?`, { title: 'Alerta de alergia', confirmLabel: 'Agregar de todas formas', tone: 'error' })
  }

  function openAllergySelection() {
    setAllergyDraft(normalizeOrderAllergySelection(orderAllergies))
    setShowAllergyModal(true)
  }

  async function saveAllergySelection() {
    const next = normalizeOrderAllergySelection(allergyDraft)

    if (orderAllergies.length && !next.length) {
      const confirmed = await askConfirmation(
        'Vas a eliminar todas las alergias declaradas de este pedido. ¿Confirmas que el cliente ya no debe tener esta alerta?', { title: 'Eliminar alertas de alergia', confirmLabel: 'Eliminar alertas', tone: 'error' })
      if (!confirmed) return
    }

    setAllergySaving(true)
    try {
      const result = await saveCurrentOrderAllergies(next)
      if (!result?.ok) {
        showMessage(result?.message || 'No se pudieron guardar las alergias del pedido.')
        return
      }

      setShowAllergyModal(false)

      if (next.length && draft.length) {
        const selectedIds = new Set(next.map((item) => String(item.allergenId)))
        const conflictingDraft = draft.filter((line) => {
          const product = products.find((candidate) => String(candidate.id) === String(line.productId))
          return (product?.allergens || []).some((item) => selectedIds.has(String(item.allergenId)))
        })

        if (conflictingDraft.length) {
          showMessage(
            `⚠ Revisa el pedido: ${conflictingDraft.map((line) => line.name).join(', ')} coincide con una alergia declarada.`,
          )
        }
      }
    } finally {
      setAllergySaving(false)
    }
  }

  async function addAvailableProduct(product) {
    const availability = inventoryStateFor(product.id)
    if (availability.blocked) {
      showMessage('Este producto no tiene insumos suficientes para preparar otra unidad.')
      return
    }
    if (!await confirmProductAllergyConflict(product)) return
    addProduct(product)
  }

  async function increaseDraftQuantity(line) {
    const availability = inventoryStateFor(line.productId)
    if (availability.blocked) {
      showMessage('No quedan insumos suficientes para agregar otra unidad de este producto.')
      return
    }
    const product = products.find((candidate) => String(candidate.id) === String(line.productId))
    if (product && !await confirmProductAllergyConflict(product)) return
    changeDraftQuantity(line.draftId, 1)
  }

  const activeZones = useMemo(
    () => state.zones.filter((zone) => zone.active !== false).sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)),
    [state.zones],
  )

  const targetTables = useMemo(() => state.tables.filter((table) => (
    table.active !== false
    && table.zoneId === targetZoneId
    && table.id !== currentTableId
    && !(currentOrder?.tableIds || []).includes(table.id)
  )), [state.tables, targetZoneId, currentTableId, currentOrder])

  const draftTotal = draft.reduce((sum, line) => sum + line.price * line.quantity, 0)
  const currentOrderTotal = currentOrder ? orderTotal(currentOrder) : 0
  const currentTableLabel = currentTableId ? getTableLabel(currentTableId) : 'Mesa —'
  const deliveryInfo = currentOrder?.delivery || currentDelivery
  const accountTableLabel = currentOrder?.tableIds?.length
    ? currentOrder.tableIds.map((id) => getTableLabel(id)).join(' + ')
    : currentTableLabel
  const tableOrders = useMemo(() => {
    if (orderMode !== 'table' || !currentTableId) return []
    return state.orders
      .filter((order) => (
        order.mode === 'table'
        && (order.tableIds || []).includes(currentTableId)
        && !['closed', 'cancelled', 'merged'].includes(order.status)
        && (order.rounds?.length || 0) > 0
      ))
      .sort((a, b) => (a.created || 0) - (b.created || 0))
  }, [state.orders, orderMode, currentTableId])

  const tableAccountTotal = tableOrders.reduce((sum, order) => sum + orderTotal(order), 0)
  const tableAccountPaid = tableOrders.reduce((sum, order) => sum + orderPaidTotal(order), 0)
  const tableAccountBalance = tableOrders.reduce((sum, order) => sum + orderBalance(order), 0)
  const tableRefundDue = tableOrders.reduce((sum, order) => sum + Number(order.refundDue || 0), 0)
  const currentOrderPaid = currentOrder ? orderPaidTotal(currentOrder) : 0
  const accountHasPayment = orderMode === 'table'
    ? tableAccountPaid > 0.005
    : currentOrderPaid > 0.005
  const accountTotal = (orderMode === 'table' ? tableAccountTotal : currentOrderTotal) + draftTotal
  const tableAccountFullyPaid = orderMode === 'table'
    && tableAccountTotal > 0.005
    && tableAccountBalance <= 0.005
  const tableAccountItems = useMemo(() => (
    tableOrders.flatMap((order) => (
      (order.rounds || []).flatMap((round) => (
        (round.items || []).filter((item) => !item.voided)
      ))
    ))
  ), [tableOrders])
  const tableAccountFullyDelivered = tableAccountItems.length > 0
    && tableAccountItems.every((item) => item.prepStatus === 'delivered')
  const tableAccountPartiallyPaid = orderMode === 'table'
    && tableAccountPaid > 0.005
    && tableAccountBalance > 0.005
  const tableAccountUnpaid = orderMode === 'table'
    && tableAccountPaid <= 0.005

  const accountOrders = useMemo(() => {
    if (orderMode === 'table') return tableOrders
    if (!currentOrder || !(currentOrder.rounds || []).length) return []
    if (['closed', 'cancelled', 'merged'].includes(currentOrder.status)) return []
    return [currentOrder]
  }, [orderMode, tableOrders, currentOrder])

  const paymentAccountTotal = accountOrders.reduce((sum, order) => sum + orderTotal(order), 0)
  const paymentAccountPaid = accountOrders.reduce((sum, order) => sum + orderPaidTotal(order), 0)
  const paymentAccountBalance = accountOrders.reduce((sum, order) => sum + orderBalance(order), 0)
  const paymentAccountRefundDue = accountOrders.reduce(
    (sum, order) => sum + Number(order.refundDue || 0),
    0,
  )
  const paymentAccountFullyPaid = accountOrders.length > 0
    && paymentAccountTotal > 0.005
    && paymentAccountBalance <= 0.005

  const currentOrderItems = useMemo(() => (
    (currentOrder?.rounds || []).flatMap((round) => (
      (round.items || []).filter((item) => !item.voided)
    ))
  ), [currentOrder])

  const currentOrderFullyDelivered = currentOrderItems.length > 0
    && currentOrderItems.every((item) => item.prepStatus === 'delivered')

  const currentQuickFullyPaid = orderMode === 'quick'
    && currentOrder
    && orderTotal(currentOrder) > 0.005
    && orderBalance(currentOrder) <= 0.005

  const currentDeliveryFullyPaid = orderMode === 'delivery'
    && currentOrder
    && orderTotal(currentOrder) > 0.005
    && orderBalance(currentOrder) <= 0.005

  const manualQuickIdentity = state.settings.allowPager !== false
  const quickIdentifier = quickServiceIdentity({
    id: currentOrder?.id,
    pager: pager || currentOrder?.pager,
    customerName: quickCustomerName || currentOrder?.customerName,
  }, {
    manual: manualQuickIdentity,
    fallback: 'NUEVO PEDIDO',
  })

  const paymentAccountLabel = orderMode === 'table'
    ? accountTableLabel
    : orderMode === 'delivery'
      ? `Domicilio #${currentOrder?.id || '—'} · ${deliveryInfo?.customerName || 'Cliente'}`
      : quickIdentifier

  const orderContext = orderMode === 'table'
    ? {
        icon: '🍽️',
        type: 'MESA',
        primary: accountTableLabel,
        secondary: currentOrder?.tableIds?.length > 1 ? 'Mesas unidas' : 'Cuenta de mesa',
      }
    : orderMode === 'delivery'
      ? {
          icon: '🚚',
          type: 'DOMICILIO',
          primary: deliveryInfo?.customerName || 'Cliente',
          secondary: [
            deliveryInfo?.address,
            deliveryInfo?.neighborhood,
            deliveryInfo?.city,
          ].filter(Boolean).join(' · ') || 'Pedido a domicilio',
        }
      : {
          icon: '⚡',
          type: 'SERVICIO RÁPIDO',
          primary: quickIdentifier,
          secondary: manualQuickIdentity ? '' : 'Turno automático',
        }

  useEffect(() => {
    if (orderMode !== 'quick' || !currentOrder || !manualQuickIdentity) {
      setShowQuickIdentitySetup(false)
      return
    }

    const alreadyIdentified = Boolean(
      String(currentOrder.pager || '').trim()
      || String(currentOrder.customerName || '').trim(),
    )

    setShowQuickIdentitySetup(!alreadyIdentified)
  }, [
    orderMode,
    currentOrder?.id,
    currentOrder?.pager,
    currentOrder?.customerName,
    manualQuickIdentity,
  ])

  useEffect(() => {
    if (orderMode !== 'table' || !currentTableId) {
      tableAccountLifecycleRef.current = null
      return
    }

    if (tableOrders.length > 0) {
      tableAccountLifecycleRef.current = {
        tableId: currentTableId,
        fullyPaid: tableAccountFullyPaid,
        fullyDelivered: tableAccountFullyDelivered,
      }

      if (tableAccountFullyPaid && tableAccountFullyDelivered && draft.length === 0) {
        tableAccountLifecycleRef.current = null
        onNavigate('tables')
      }
      return
    }

    const previousAccount = tableAccountLifecycleRef.current
    const completedAfterLastUpdate = previousAccount?.tableId === currentTableId
      && (previousAccount.fullyPaid || previousAccount.fullyDelivered)

    if (completedAfterLastUpdate && draft.length === 0) {
      tableAccountLifecycleRef.current = null
      onNavigate('tables')
    } else if (previousAccount?.tableId !== currentTableId) {
      tableAccountLifecycleRef.current = null
    }
  }, [
    orderMode,
    currentTableId,
    tableOrders,
    tableAccountFullyPaid,
    tableAccountFullyDelivered,
    draft.length,
    onNavigate,
  ])

  useEffect(() => {
    if (orderMode !== 'quick') {
      quickAccountLifecycleRef.current = null
      return
    }

    if (currentOrder) {
      quickAccountLifecycleRef.current = {
        orderId: currentOrder.id,
        fullyPaid: currentQuickFullyPaid,
        fullyDelivered: currentOrderFullyDelivered,
      }

      if (currentQuickFullyPaid && currentOrderFullyDelivered && draft.length === 0) {
        quickAccountLifecycleRef.current = null
        onNavigate('quick-service')
      }
      return
    }

    const previousAccount = quickAccountLifecycleRef.current
    const completedAfterLastUpdate = previousAccount?.orderId === currentOrderId
      && (previousAccount.fullyPaid || previousAccount.fullyDelivered)

    if (completedAfterLastUpdate && draft.length === 0) {
      quickAccountLifecycleRef.current = null
      onNavigate('quick-service')
    }
  }, [
    orderMode,
    currentOrder,
    currentOrderId,
    currentQuickFullyPaid,
    currentOrderFullyDelivered,
    draft.length,
    onNavigate,
  ])

  useEffect(() => {
    if (orderMode !== 'delivery') {
      deliveryAccountLifecycleRef.current = null
      return
    }

    if (currentOrder) {
      deliveryAccountLifecycleRef.current = {
        orderId: currentOrder.id,
        fullyPaid: currentDeliveryFullyPaid,
        fullyDelivered: currentOrderFullyDelivered,
      }

      if (currentDeliveryFullyPaid && currentOrderFullyDelivered && draft.length === 0) {
        deliveryAccountLifecycleRef.current = null
        onNavigate('deliveries')
      }
      return
    }

    const previousAccount = deliveryAccountLifecycleRef.current
    const completedAfterLastUpdate = previousAccount?.orderId === currentOrderId
      && (previousAccount.fullyPaid || previousAccount.fullyDelivered)

    if (completedAfterLastUpdate && draft.length === 0) {
      deliveryAccountLifecycleRef.current = null
      onNavigate('deliveries')
    }
  }, [
    orderMode,
    currentOrder,
    currentOrderId,
    currentDeliveryFullyPaid,
    currentOrderFullyDelivered,
    draft.length,
    onNavigate,
  ])

  const requestableItems = useMemo(() => (
    (currentOrder?.rounds || []).flatMap((round) => (
      (round.items || [])
        .filter((item) => !item.voided && item.prepStatus !== 'delivered')
        .map((item) => ({
          roundId: round.id,
          lineId: item.lineId,
          name: item.name,
          quantity: Number(item.quantity || 0),
          amount: Number(item.price || 0) * Number(item.quantity || 0),
        }))
    ))
  ), [currentOrder])

  const accountVoidItems = useMemo(() => (
    tableOrders.flatMap((order) => (
      (order.rounds || []).flatMap((round) => (
        (round.items || [])
          .filter((item) => !item.voided)
          .map((item) => ({
            orderId: order.id,
            roundId: round.id,
            lineId: item.lineId,
            name: item.name,
            quantity: Number(item.quantity || 0),
            amount: Number(item.price || 0) * Number(item.quantity || 0),
          }))
      ))
    ))
  ), [tableOrders])

  const accountVoidRef = tableOrders.length
    ? tableOrders.map((order) => order.id).join('+')
    : (currentOrder?.id || '')

  const latestVoidRequestByLine = useMemo(() => {
    const map = new Map()

    ;(myVoidRequests || []).forEach((request) => {
      ;(request.items || []).forEach((item) => {
        if (!map.has(String(item.lineId))) map.set(String(item.lineId), request)
      })
    })

    return map
  }, [myVoidRequests])

  function allocateAccountPayment(requestedAmount) {
    let remaining = Math.min(Number(requestedAmount || 0), paymentAccountBalance)
    const allocations = []

    for (const order of accountOrders) {
      if (remaining <= 0.005) break
      const balance = orderBalance(order)
      if (balance <= 0.005) continue
      const amount = Math.min(balance, remaining)
      allocations.push({ orderId: order.id, amount })
      remaining -= amount
    }

    return allocations
  }

  async function saveQuickIdentity({ required = false, closeSetup = false } = {}) {
    if (orderMode !== 'quick' || !currentOrder) return { ok: false }
    if (!manualQuickIdentity) return { ok: true }

    const normalizedPager = pager.trim()
    const normalizedCustomer = quickCustomerName.trim()

    if (normalizedPager && normalizedCustomer) {
      showMessage('Usa un número o el nombre del cliente, no ambos.')
      return { ok: false }
    }

    if (!normalizedPager && !normalizedCustomer) {
      if (required) {
        showMessage('Digita un número o el nombre del cliente para continuar.')
      }
      return { ok: !required }
    }

    setQuickIdentitySaving(true)
    try {
      const result = await updateQuickOrderIdentity({
        pager: normalizedPager,
        customerName: normalizedCustomer,
      })

      if (!result?.ok) {
        showMessage(result?.message || 'No se pudo guardar la identificación del pedido.')
        return result
      }

      if (closeSetup) setShowQuickIdentitySetup(false)
      return { ok: true }
    } finally {
      setQuickIdentitySaving(false)
    }
  }

  useEffect(() => {
    if (!(showCharge || showSplit) || orderMode !== 'delivery' || !restaurantId || !currentOrder) {
      return undefined
    }

    let cancelled = false
    const assignedCourier = currentOrder.delivery?.courier || null

    setDeliveryCourierLoading(true)
    setDeliveryCourierError('')
    setNewDeliveryCourier(EMPTY_DELIVERY_COURIER)
    setDeliveryCourierMode(assignedCourier?.id ? 'existing' : 'existing')
    setDeliveryCourierId(assignedCourier?.id || '')

    listDeliveryCouriers(restaurantId)
      .then((couriers) => {
        if (cancelled) return
        const next = Array.isArray(couriers) ? couriers.slice() : []

        if (assignedCourier?.id && !next.some((courier) => String(courier.id) === String(assignedCourier.id))) {
          next.unshift(assignedCourier)
        }

        setDeliveryCouriers(next)
        if (!assignedCourier?.id && !next.length) {
          setDeliveryCourierMode('new')
        }
      })
      .catch((error) => {
        if (cancelled) return
        setDeliveryCouriers([])
        setDeliveryCourierError(error?.message || 'No se pudieron cargar los domiciliarios.')
        if (!assignedCourier?.id) setDeliveryCourierMode('new')
      })
      .finally(() => {
        if (!cancelled) setDeliveryCourierLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [
    showCharge,
    showSplit,
    orderMode,
    restaurantId,
    currentOrder?.id,
    currentOrder?.delivery?.courier?.id,
  ])

  async function ensureDeliveryCourierAssigned() {
    if (orderMode !== 'delivery') return { ok: true }
    if (!currentOrder) return { ok: false, message: 'No hay un domicilio abierto.' }
    if (deliveryCourierLoading) {
      return { ok: false, message: 'Espera a que termine de cargar la lista de domiciliarios.' }
    }

    if (auth.isDesignMode) {
      if (deliveryCourierMode === 'new') {
        return validateDeliveryCourierForm(newDeliveryCourier)
      }
      if (!deliveryCourierId) {
        return { ok: false, message: 'Selecciona el domiciliario que recogió el pedido.' }
      }
      return { ok: true }
    }

    if (!restaurantId || !currentOrder.serverId) {
      return { ok: false, message: 'El domicilio todavía no está sincronizado.' }
    }

    try {
      let courierId = deliveryCourierId

      if (deliveryCourierMode === 'new') {
        const validation = validateDeliveryCourierForm(newDeliveryCourier)
        if (!validation.ok) return validation

        const courier = await saveDeliveryCourier(restaurantId, validation.courier)
        if (!courier?.id) {
          return { ok: false, message: 'No se pudo registrar el domiciliario.' }
        }

        courierId = courier.id
        setDeliveryCourierId(courier.id)
        setDeliveryCourierMode('existing')
        setDeliveryCouriers((current) => {
          const next = current.filter((item) => String(item.id) !== String(courier.id))
          return [courier, ...next]
        })
      }

      if (!courierId) {
        return { ok: false, message: 'Selecciona el domiciliario que recogió el pedido.' }
      }

      const assigned = await assignDeliveryCourier(currentOrder.serverId, courierId)
      if (!assigned?.id) {
        return { ok: false, message: 'No se pudo asignar el domiciliario al pedido.' }
      }

      await refreshOperationalOrdersByIds([currentOrder.serverId], activeLocation)
      return { ok: true, courier: assigned }
    } catch (error) {
      return {
        ok: false,
        message: error?.message || 'No se pudo guardar el domiciliario del pedido.',
      }
    }
  }

  async function openChargeModal() {
    if (!canCharge) return showMessage('Tu rol no tiene permiso para cobrar cuentas.')
    if (!accountOrders.length) {
      return showMessage('Primero debes enviar productos a preparación antes de cobrar.')
    }
    if (paymentAccountBalance <= 0.005) return showMessage('Esta cuenta ya está pagada.')

    if (draft.length) {
      const continueAnyway = await askConfirmation(
        'Hay productos nuevos SIN ENVIAR. Esos productos todavía no forman parte del saldo a cobrar. ¿Quieres cobrar únicamente lo ya enviado?', { title: 'Productos sin enviar', confirmLabel: 'Cobrar lo enviado', tone: 'warning' })
      if (!continueAnyway) return
    }

    setChargeAmount(paymentAccountBalance.toFixed(2))
    setChargeMethod('card')
    setChargeInvoiceCustomer(invoiceCustomerFromOrders(accountOrders))
    setShowCharge(true)
  }

  async function openSplitModal() {
    if (!canCharge) return showMessage('Tu rol no tiene permiso para dividir o cobrar cuentas.')
    if (!accountOrders.length) {
      return showMessage('Primero debes enviar productos a preparación antes de dividir o cobrar la cuenta.')
    }
    if (paymentAccountBalance <= 0.005) return showMessage('Esta cuenta ya está pagada.')

    if (draft.length) {
      const continueAnyway = await askConfirmation(
        'Hay productos nuevos SIN ENVIAR. Esos productos todavía no forman parte de la cuenta que vas a dividir. ¿Quieres continuar con lo ya enviado?', { title: 'Productos sin enviar', confirmLabel: 'Dividir lo enviado', tone: 'warning' })
      if (!continueAnyway) return
    }

    if (!showCharge) setChargeInvoiceCustomer(invoiceCustomerFromOrders(accountOrders))
    setShowCharge(false)
    setShowSplit(true)
  }

  async function refreshMyVoidRequests({ silent = false } = {}) {
    if (!restaurantId || !currentOrder?.id || !canRequestUnpaidVoid) {
      setMyVoidRequests([])
      return
    }

    try {
      const requests = await listMyKitchenVoidRequests(restaurantId, currentOrder.id)
      setMyVoidRequests(requests)
    } catch (error) {
      if (!silent) showMessage(error?.message || 'No se pudieron consultar las solicitudes de anulación.')
    }
  }

  useEffect(() => {
    if (!restaurantId || !currentOrder?.id || !canRequestUnpaidVoid) {
      setMyVoidRequests([])
      return undefined
    }

    refreshMyVoidRequests({ silent: true })
    return undefined
  }, [restaurantId, currentOrder?.id, canRequestUnpaidVoid, voidRequestsVersion])

  function openUnpaidVoidRequest() {
    if (!currentOrder || !tableAccountUnpaid) return
    if (!canRequestUnpaidVoid) return showMessage('Tu rol no puede solicitar anulaciones a Cocina.')
    if (!requestableItems.length) return showMessage('No hay productos enviados disponibles para solicitar anulación.')

    setUnpaidVoidSelected({})
    setUnpaidVoidReason('')
    setShowUnpaidVoidRequest(true)
  }

  function toggleUnpaidVoidLine(lineId) {
    setUnpaidVoidSelected((current) => ({
      ...current,
      [lineId]: !current[lineId],
    }))
  }

  async function submitUnpaidVoidRequest() {
    if (!currentOrder || !restaurantId) return

    if (!tableAccountUnpaid) {
      return showMessage('La cuenta ya tiene pagos. La anulación debe pasar al flujo de cuenta completa con administrador.')
    }

    const items = requestableItems.filter((item) => unpaidVoidSelected[item.lineId])
    if (!items.length) return showMessage('Selecciona al menos un producto.')
    if (unpaidVoidReason.trim().length < 4) return showMessage('Escribe un motivo claro para la solicitud.')

    setUnpaidVoidBusy(true)
    try {
      await createKitchenVoidRequest({
        restaurantId,
        orderRef: currentOrder.id,
        tableLabel: accountTableLabel,
        items,
        reason: unpaidVoidReason.trim(),
      })

      setShowUnpaidVoidRequest(false)
      setUnpaidVoidSelected({})
      setUnpaidVoidReason('')
      await refreshMyVoidRequests({ silent: true })
    } catch (error) {
      showMessage(error?.message || 'No se pudo enviar la solicitud a Cocina.')
    } finally {
      setUnpaidVoidBusy(false)
    }
  }

  function openAccountVoid() {
    if (!tableAccountPartiallyPaid || !tableOrders.length) return

    if (!canVoidPartialAccount) {
      return showMessage('Tu rol no puede solicitar la anulación de una cuenta parcialmente pagada.')
    }

    if (tableOrders.some((order) => orderHasInvoice(order))) {
      return showMessage('La cuenta tiene una factura emitida y requiere el flujo fiscal correspondiente.')
    }

    setShowAccountVoid(true)
    setAccountVoidReason('')
    setAccountVoidRequestId(null)
    setAccountVoidCode('')
    setAccountVoidExpiresAt(null)
  }

  function closeAccountVoid() {
    if (accountVoidBusy) return
    setShowAccountVoid(false)
    setAccountVoidReason('')
    setAccountVoidRequestId(null)
    setAccountVoidCode('')
    setAccountVoidExpiresAt(null)
  }

  async function requestAccountVoidCode() {
    if (!restaurantId || !accountVoidRef) return
    if (!tableAccountPartiallyPaid) {
      return showMessage('Esta cuenta ya no está parcialmente pagada.')
    }
    if (accountVoidReason.trim().length < 4) {
      return showMessage('Escribe un motivo claro para anular la cuenta completa.')
    }

    setAccountVoidBusy(true)
    try {
      const result = await requestAccountVoidAuthorization({
        restaurantId,
        orderRef: accountVoidRef,
        tableLabel: accountTableLabel,
        amountPaid: tableAccountPaid,
        reason: accountVoidReason.trim(),
      })

      setAccountVoidRequestId(result.requestId)
      setAccountVoidExpiresAt(result.expiresAt || null)
      setAccountVoidCode('')
    } catch (error) {
      showMessage(error?.message || 'No se pudo enviar el código al administrador.')
    } finally {
      setAccountVoidBusy(false)
    }
  }

  async function confirmAccountVoidCode() {
    if (!accountVoidRequestId || !tableAccountPartiallyPaid) return

    const code = accountVoidCode.trim()
    if (!/^\d{6}$/.test(code)) {
      return showMessage('Introduce el código de 6 dígitos enviado al administrador.')
    }

    setAccountVoidBusy(true)

    try {
      const auditId = await consumeAccountVoidAuthorization({
        requestId: accountVoidRequestId,
        code,
        orderRef: accountVoidRef,
        tableLabel: accountTableLabel,
        items: accountVoidItems,
        reason: accountVoidReason.trim(),
        amountPaid: tableAccountPaid,
      })

      const result = await voidPaidTableAccount(
        tableOrders.map((order) => order.id),
        {
          reason: accountVoidReason.trim(),
          auditId,
          authorizationRequestId: accountVoidRequestId,
        },
      )

      if (!result.ok) throw new Error(result.message)

      let emailWarning = ''
      try {
        await sendAccountVoidConfirmation(auditId)
      } catch (error) {
        emailWarning = '\n\nLa cuenta fue anulada, pero no se pudo enviar el correo de confirmación.'
      }

      setAccountVoidBusy(false)
      setShowAccountVoid(false)
      setAccountVoidReason('')
      setAccountVoidRequestId(null)
      setAccountVoidCode('')
      setAccountVoidExpiresAt(null)

      showMessage(`Cuenta completa anulada. Reembolso pendiente: ${formatMoney(result.refundDue)}.${emailWarning}`, { tone: emailWarning ? 'warning' : 'success', title: 'Cuenta anulada' })
    } catch (error) {
      showMessage(error?.message || 'El código no pudo validar la anulación de la cuenta.')
    } finally {
      setAccountVoidBusy(false)
    }
  }

  async function confirmCharge() {
    if (!canCharge) return showMessage('Tu rol no tiene permiso para cobrar cuentas.')

    const amount = Number(String(chargeAmount).replace(',', '.'))
    if (!Number.isFinite(amount) || amount <= 0) return showMessage('Introduce un importe válido.')
    if (amount > paymentAccountBalance + 0.005) return showMessage('El importe supera el saldo pendiente.')

    const allocations = allocateAccountPayment(amount)
    if (!allocations.length) return showMessage('No hay saldo pendiente para cobrar.')

    const customerResult = validateInvoiceCustomer(chargeInvoiceCustomer)
    if (!customerResult.ok) return showMessage(customerResult.message)

    setChargeBusy(true)
    try {
      const courierResult = await ensureDeliveryCourierAssigned()
      if (!courierResult.ok) return showMessage(courierResult.message)

      const result = await recordPayments(allocations, chargeMethod, customerResult.customer)
      if (!result.ok) return showMessage(result.message)

      setShowCharge(false)
      setChargeAmount('')
      notify('Pago registrado.')
    } finally {
      setChargeBusy(false)
    }
  }

  async function handleSend() {
    if (sendingRef.current || !draft.length || draftInventoryBlocked) return
    if (terminal && !navigator.onLine) return showMessage('Sin conexión. El pedido sigue pendiente de envío.')
    sendingRef.current = true
    setSending(true)
    try {
      if (terminal && !await askConfirmation(
        `${orderContext.primary} · ${units} ${units===1?'unidad':'unidades'}\n\n${draft.map(line => `${line.quantity} × ${line.name}${line.note ? ' · '+line.note : ''}`).join('\n')}\n\nPor enviar: ${formatMoney(draftTotal)}`,
        { title:'Enviar a preparación', confirmLabel:'Enviar pedido', cancelLabel:'Revisar', tone:'info' },
      )) return
      await submitRound()
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  async function submitRound() {
    const conflicts = draft
      .map((line) => ({
        line,
        status: allergyStatusForProduct(line.productId),
      }))
      .filter(({ status }) => status.conflicts.length)

    if (conflicts.length) {
      const summary = conflicts
        .map(({ line, status }) => `• ${line.name}: ${status.level === 'contains' ? 'CONTIENE' : 'PUEDE CONTENER'} ${conflictNames(status)}`)
        .join('\n')

      const confirmed = await askConfirmation(
        `El cliente declaró: ${declaredAllergyLabel}.\n\n${summary}\n\nSi continúas, Cocina recibirá el pedido con una alerta visible. ¿Enviar de todas formas?`, { title: 'Alerta de alergia antes de cocina', confirmLabel: 'Enviar de todas formas', tone: 'error' })
      if (!confirmed) return
    }

    if (terminal && navigator.onLine === false) return showMessage('Sin conexión. El pedido sigue pendiente de envío.')
    const result = await sendDraft({ prepaid: false })
    if (!result.ok) showMessage(result.message)
    else {
      notify('Pedido enviado a preparación.')
      if (terminal) {
        setSearch('')
        setCategory('all')
        setReview(true)
        cartScroll.current?.scrollTo(0,0)
      }
    }
  }

  function openTableSelector(action) {
    if (!currentTableId) return showMessage('Selecciona primero una mesa de origen.')
    if (action === 'join' && !currentOrder) return showMessage('Abre primero una cuenta antes de unir otra mesa.')
    setTableAction(action)
    setTargetZoneId('')
    setTargetTableId('')
  }

  function closeTableSelector() {
    setTableAction(null)
    setTargetZoneId('')
    setTargetTableId('')
  }

  async function confirmTableAction() {
    if (!targetZoneId || !targetTableId) return showMessage('Selecciona el área y la mesa destino.')
    const status = getTableTransferStatus(targetTableId)
    if (status === 'occupied') return showMessage('Esa mesa está ocupada y no puede seleccionarse.')
    if (status === 'unavailable') return showMessage('Esa mesa no está disponible.')

    if (status === 'reserved') {
      const accepted = await askConfirmation('La mesa seleccionada está RESERVADA. ¿Quieres usarla de todas formas?', { title: 'Mesa reservada', confirmLabel: 'Usar mesa', tone: 'warning' })
      if (!accepted) return
    }

    const result = tableAction === 'join'
      ? await joinTable(targetTableId)
      : await transferCurrentTable(targetTableId)

    if (!result.ok) return showMessage(result.message)
    closeTableSelector()
  }

  return (
    <section className={terminal ? 'view active term-order' : 'view active order-view'} data-review={review}>
      {terminal && <>
        <header className="term-head">
          <button className="term-square" disabled={sending} onClick={returnFromOrder} aria-label="Volver"><TerminalIcon name="back"/></button>
          <HomeButton disabled={sending}/>
          <div><small>{orderContext.type}{activeLocation?.name ? ' · '+activeLocation.name : ''}</small><strong>{orderContext.primary}</strong></div>
          <button className="term-small" disabled={sending} onClick={openAllergySelection}><TerminalIcon name="allergy"/>Alergias{orderAllergies.length ? ' ('+orderAllergies.length+')':''}</button>
          {orderMode==='table' && <button className="term-square" disabled={sending} onClick={()=>setOptions(true)} aria-label="Opciones de mesa"><TerminalIcon name="options"/></button>}
          {orderMode==='delivery' && deliveryInfo && <button className="term-square" disabled={sending} onClick={()=>setShowDeliveryDetails(true)} aria-label="Datos del domicilio"><TerminalIcon name="options"/></button>}
        </header>
        {!online && <div role="status" className="term-warning">Sin conexión · Envíos y cobros en pausa</div>}
        {options && <ModalFrame className="modal open term-sheet" onClick={()=>setOptions(false)}>
          <div className="modal-card" onClick={e=>e.stopPropagation()}>
            <div className="term-row"><h3>{orderContext.primary}</h3><button className="term-square" aria-label="Cerrar" onClick={()=>setOptions(false)}><TerminalIcon name="close"/></button></div>
            <div className="term-options">
              <button className="term-small" disabled={!currentTableId} onClick={()=>{setOptions(false);openTableSelector('transfer')}}>Cambiar mesa</button>
              <button className="term-small" disabled={!currentOrder} onClick={()=>{setOptions(false);openTableSelector('join')}}>Unir mesa</button>
            </div>
          </div>
        </ModalFrame>}
      </>}
      {showQuickIdentitySetup && orderMode === 'quick' && currentOrder && (
        <ModalFrame className="modal open quick-identity-setup-modal" onHomeRequest={go=>{if (!quickIdentitySaving) go()}} onClick={terminal ? e=>{if(e.type==='keydown' && !quickIdentitySaving) void leaveOrder()} : undefined}>
          <div className="modal-card quick-identity-setup-card">
            <div className="quick-identity-title">
              <h3>Identificación del pedido</h3>
              <p>Usa un número o el nombre del cliente.</p>
            </div>

            <div className="quick-identity-grid quick-identity-grid-modal">
              <label>
                <span>{terminal ? 'Número' : 'PAGER'}</span>
                <input
                  autoFocus
                  value={pager}
                  disabled={Boolean(quickCustomerName.trim()) || quickIdentitySaving}
                  onChange={(event) => setPager(event.target.value)}
                  placeholder="Ej. 01"
                />
              </label>

              <div className="quick-identity-or">o</div>

              <label>
                <span>Nombre del cliente</span>
                <input
                  value={quickCustomerName}
                  disabled={Boolean(pager.trim()) || quickIdentitySaving}
                  onChange={(event) => setQuickCustomerName(event.target.value)}
                  placeholder="Ej. Mariana"
                />
              </label>
            </div>

            <div className="quick-identity-setup-actions">
              {terminal && <button className="btn" disabled={quickIdentitySaving} onClick={leaveOrder}>Volver</button>}
              <button
                className="btn primary"
                disabled={quickIdentitySaving || (!pager.trim() && !quickCustomerName.trim())}
                onClick={() => saveQuickIdentity({ required: true, closeSetup: true })}
              >
                {quickIdentitySaving ? 'Guardando…' : terminal ? 'Continuar' : 'Continuar con el pedido'}
              </button>
            </div>
          </div>
        </ModalFrame>
      )}

      <div className={terminal ? 'term-workspace' : 'order-layout order-workspace'} inert={terminal && sending ? true : undefined}>
        <div className={terminal ? 'term-catalog' : 'order-menu-column'}>
          {terminal ? <div className="term-search">
            <TerminalIcon name="search"/>
            <input aria-label="Buscar producto" type="text" enterKeyHint="search" autoComplete="off" placeholder="Buscar producto" value={search}
              onKeyDown={e=>{if (e.key==='Enter') e.currentTarget.blur()}}
              onChange={e=>{setSearch(e.target.value); setCategory('all')}}/>
            {search && <button className="term-square" aria-label="Limpiar búsqueda" onClick={()=>setSearch('')}><TerminalIcon name="close"/></button>}
          </div> : <div className="order-tools order-tools-compact">
            <input
              className="order-product-search"
              value={search}
              placeholder="Buscar producto…"
              onChange={(event) => setSearch(event.target.value)}
            />
            <button
              type="button"
              className={`btn order-allergy-button ${orderAllergies.length ? 'active' : ''}`}
              onClick={openAllergySelection}
            >
              🚨 Alergias{orderAllergies.length ? ` (${orderAllergies.length})` : ''}
            </button>
            {orderMode === 'table' && <button className="btn" disabled={!currentTableId} onClick={() => openTableSelector('transfer')}>⇄ Cambiar mesa</button>}
            {orderMode === 'table' && <button className="btn" disabled={!currentOrder} onClick={() => openTableSelector('join')}>⊕ Unir mesa</button>}
          </div>}

          {orderAllergies.length > 0 && (
            <div className="order-active-allergy-banner">
              <div>
                <strong>🚨 ALERGIA DECLARADA</strong>
                <span>{declaredAllergyLabel}</span>
              </div>
              <button type="button" onClick={openAllergySelection}>Editar</button>
            </div>
          )}

          <div className={terminal ? 'term-categories' : 'order-category-filter order-category-filter-compact'} role="group" aria-label="Categorías del menú">
            <button
              type="button"
              className={`${terminal ? 'term-category' : 'order-category-btn'} ${category === 'all' ? 'active' : ''}`}
              aria-pressed={category === 'all'}
              onClick={() => setCategory('all')}
            >
              Todas
            </button>

            {categoryOptions.map((categoryName) => (
              <button
                type="button"
                key={categoryName}
                className={`${terminal ? 'term-category' : 'order-category-btn'} ${category === categoryName ? 'active' : ''}`}
                aria-pressed={category === categoryName}
                onClick={() => setCategory(categoryName)}
              >
                {categoryName}
              </button>
            ))}
          </div>
          <div className={terminal ? 'term-panel' : 'card order-menu-panel'}>
            {!terminal && <div className="section-title order-panel-header">
              <h3>Menú</h3>
              <span className={`badge ${inventoryControlEnabled ? 'ok-badge' : ''}`}>
                {inventoryControlEnabled ? 'Stock protegido' : 'Bloqueo de stock desactivado'}
              </span>
            </div>}

            <div ref={menuScroll} className={terminal ? 'term-products' : 'products order-menu-scroll'}>
              {filteredProducts.length ? filteredProducts.map((product) => {
                const availability = inventoryStateFor(product.id)
                const availabilityText = availability.controlled
                  ? availability.blocked
                    ? 'No disponible · faltan insumos'
                    : `${availability.remaining} ${availability.remaining === 1 ? 'unidad disponible' : 'unidades disponibles'}`
                  : product.trackInventory
                    ? 'Sin receta de inventario'
                    : 'Sin control de inventario'

                const allergyStatus = allergyStatusForProduct(product)

                return (
                  <button
                    className={`${terminal ? 'term-product' : 'product order-menu-product'} ${availability.blocked ? 'stock-blocked' : availability.controlled ? 'stock-controlled' : ''} ${allergyStatus.level === 'contains' ? 'allergy-conflict-contains' : allergyStatus.level === 'may_contain' ? 'allergy-conflict-may' : orderAllergies.length ? 'allergy-aware' : ''}`}
                    key={product.id}
                    onClick={() => addAvailableProduct(product)}
                    disabled={availability.blocked}
                  >
                    {terminal && <span className="term-station">{preparationStationLabel(product.station)}
                      {quantities.has(product.id) && <b aria-label="Cantidad en borrador">{quantities.get(product.id)}</b>}</span>}
                    <strong>{product.name}</strong>
                    {!terminal && <small>{product.category} · {product.station === 'bar' ? '🍸 Bar' : '🍳 Cocina'}</small>}
                    {(!terminal || availability.controlled) && <span className="product-stock-count">{availabilityText}</span>}
                    {allergyStatus.level === 'contains' && (
                      <span className="product-allergy-conflict contains">
                        🚨 CONTIENE {conflictNames(allergyStatus)}
                      </span>
                    )}
                    {allergyStatus.level === 'may_contain' && (
                      <span className="product-allergy-conflict may-contain">
                        ⚠ PUEDE CONTENER {conflictNames(allergyStatus)}
                      </span>
                    )}
                    {allergyStatus.level === 'declared' && (
                      <span className="product-allergy-aware-label">⚠ Pedido con alergia</span>
                    )}
                    {!inventoryControlEnabled && availability.controlled && availability.remaining < 1 && (
                      <span className="product-stock-warning">Se permite vender aunque el stock llegue a negativo</span>
                    )}
                    {terminal ? <span className="term-price"><b>{formatMoney(product.price)}</b>{!availability.blocked && <TerminalIcon name="plus"/>}</span> : <em>{formatMoney(product.price)}</em>}
                  </button>
                )
              }) : (
                <div className="empty-inline">No hay productos activos que coincidan con este filtro.</div>
              )}
            </div>
          </div>

        </div>

        {terminal && <button className="term-review" onClick={()=>setReview(true)}>
          <TerminalIcon name="ticket"/><span>{units ? `Ver pedido · ${units}` : 'Ver cuenta'}</span><b>{formatMoney(units ? draftTotal : accountTotal)}</b>
        </button>}
        <div className={terminal ? 'term-ticket' : 'order-cart-column'}>
          <div className={terminal ? 'term-ticket-body' : 'card order-cart'}>
            {terminal ? <div className="term-row term-ticket-title"><h3>Pedido</h3>
              <button className="term-small term-edit" onClick={()=>setReview(false)}>Añadir productos</button>
              <small>{units ? units+' sin enviar' : 'Sin productos nuevos'}</small>
            </div> : <div className="order-context-header">
              <span className="order-context-icon" aria-hidden="true">{orderContext.icon}</span>
              <div className="order-context-copy">
                <span className="order-context-type">{orderContext.type}</span>
                <strong>{orderContext.primary}</strong>
                {orderContext.secondary && <small>{orderContext.secondary}</small>}
              </div>
              {orderMode === 'delivery' && deliveryInfo && (
                <button
                  type="button"
                  className="order-context-view"
                  title="Ver datos del cliente"
                  aria-label="Ver datos del cliente"
                  onClick={() => setShowDeliveryDetails(true)}
                >
                  👁
                </button>
              )}
            </div>}

            <div className={terminal ? 'term-lines' : 'order-cart-scroll order-cart-compact-list'} ref={cartScroll}>
              {terminal && declaredAllergyLabel && <div className="term-warning">Alergias · {declaredAllergyLabel}</div>}
              {(currentOrder?.rounds || []).map((round) => (
                <div className="sent-block" key={round.id}>
                  <div className="sent-head">
                    <span>COMANDA {round.id} · {new Date(round.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    <span>{roundStatus(round)}</span>
                  </div>
                  {round.items.map((item) => (
                    <div className={`sent-line ${item.voided ? 'voided' : ''}`} key={item.lineId}>
                      <div>
                        <b>{item.quantity} × {item.name}</b>
                        {item.note && <small>↳ {item.note}</small>}
                        {sentItemAllergyNotice(item) && (
                          <small className={`sent-allergy-warning ${sentItemAllergyNotice(item).level}`}>
                            {sentItemAllergyNotice(item).text}
                          </small>
                        )}
                        <span className="station">{preparationStationLabel(item.station)} · {({ready:'Listo',delivered:'Entregado',preparing:'En preparación',sent:'Enviado',pending:'Pendiente'})[item.prepStatus] || (item.voided ? 'Anulado' : 'Enviado')}</span>
                      </div>
                      <div className="sent-price">
                        <strong>{formatMoney(item.price * item.quantity)}</strong>

                        {!item.voided && tableAccountUnpaid && latestVoidRequestByLine.get(String(item.lineId))?.status === 'pending' && (
                          <span className="void-request-state pending">Pendiente Cocina</span>
                        )}

                        {!item.voided && tableAccountUnpaid && latestVoidRequestByLine.get(String(item.lineId))?.status === 'approved' && (
                          <span className="void-request-state approved">Aprobada · aplicando</span>
                        )}

                        {!item.voided && tableAccountUnpaid && latestVoidRequestByLine.get(String(item.lineId))?.status === 'rejected' && (
                          <span className="void-request-state rejected">Rechazada</span>
                        )}

                        {item.voided && item.voidReason && (
                          <small className="voided-reason">Motivo: {item.voidReason}</small>
                        )}
                      </div>
                    </div>
                  ))}
                  {roundStatus(round) === 'LISTA' && (
                    <button className="btn" onClick={async () => {
                      const result = await markRoundDelivered(currentOrder.id, round.id)
                      if (result?.ok === false) showMessage(result.message)
                    }}>
                      ✓ Marcar comanda entregada
                    </button>
                  )}
                </div>
              ))}

              {orderMode === 'table' && tableAccountUnpaid && canRequestUnpaidVoid && requestableItems.length > 0 && (
                <button className="btn void-request-main full" onClick={openUnpaidVoidRequest}>
                  ⚠ Solicitar anulación de productos a Cocina
                </button>
              )}

              {orderMode === 'table' && tableAccountPartiallyPaid && canVoidPartialAccount && (
                <button className="btn danger-outline full" onClick={openAccountVoid}>
                  🔐 Anular cuenta completa con autorización
                </button>
              )}

              {draft.length ? (
                <div className={terminal ? 'term-draft' : undefined}>
                  {!terminal && <div className="sent-head"><span>NUEVOS · SIN ENVIAR</span><span>EDITABLE</span></div>}
                  {draft.map((line) => (
                    <div className="draft-line" key={line.draftId}>
                      <div>
                        <b>{line.name}</b>
                        <small>{preparationStationLabel(line.station)}{line.note ? ` · ${line.note}` : ''}</small>
                        {orderAllergies.length > 0 && (
                          <small className={`draft-allergy-warning ${allergyStatusForProduct(line.productId).level}`}>
                            {allergyStatusForProduct(line.productId).conflicts.length
                              ? `${allergyStatusForProduct(line.productId).level === 'contains' ? '🚨 CONFLICTO: CONTIENE' : '⚠ PUEDE CONTENER'} ${conflictNames(allergyStatusForProduct(line.productId))}`
                              : `⚠ Alergia: ${declaredAllergyLabel}`}
                          </small>
                        )}
                        <div className="line-actions">
                          <button className="mini" onClick={() => { setNoteLine(line); setNoteText(line.note || '') }}>✎ Nota</button>
                          <button className="mini danger" onClick={() => removeDraft(line.draftId)}>× Quitar</button>
                        </div>
                      </div>
                      <div>
                        <div className="qty">
                          <button aria-label={'Restar '+line.name} onClick={() => changeDraftQuantity(line.draftId, -1)}>−</button>
                          <b>{line.quantity}</b>
                          <button
                            aria-label={'Sumar '+line.name}
                            onClick={() => increaseDraftQuantity(line)}
                            disabled={inventoryStateFor(line.productId).blocked}
                            title={inventoryStateFor(line.productId).blocked ? 'No quedan insumos para otra unidad' : 'Agregar una unidad'}
                          >+</button>
                        </div>
                        {inventoryStateFor(line.productId).controlled && (
                          <small className="draft-stock-remaining">
                            {inventoryStateFor(line.productId).remaining} adicionales posibles
                          </small>
                        )}
                        <strong className="line-total">{formatMoney(line.price * line.quantity)}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              ) : terminal && currentOrder?.rounds?.length ? null : <div className="empty-inline">{terminal ? 'Elige productos del menú para empezar.' : 'No hay productos nuevos por enviar'}</div>}

              {draftInventoryBlocked && (
                <Feedback tone="warning" className="inventory-draft-warning">
                  El inventario cambió y ya no alcanza para todos los productos sin enviar. Reduce las cantidades antes de enviar a preparación.
                </Feedback>
              )}
            </div>

            <div className={terminal ? 'term-total' : 'order-cart-fixed'}>
              <div className={terminal ? 'term-summary' : 'order-summary'}>
                {terminal && units>0 && <div className="row plain"><span>Por enviar</span><b>{formatMoney(draftTotal)}</b></div>}
                <div className="row plain"><b>Total cuenta</b><strong>{formatMoney(accountTotal)}</strong></div>
                {accountOrders.length > 0 && (!terminal || !draft.length) && (
                  <>
                    <div className="row plain"><span>Pagado</span><strong>{formatMoney(paymentAccountPaid)}</strong></div>
                    <div className="row plain"><b>Saldo pendiente</b><strong>{formatMoney(paymentAccountBalance)}</strong></div>
                    {paymentAccountRefundDue > 0.005 && (
                      <div className="row plain refund-due-row"><b>Reembolso pendiente</b><strong>{formatMoney(paymentAccountRefundDue)}</strong></div>
                    )}
                  </>
                )}
              </div>

              {(!terminal || draft.length>0) && <button className="btn primary full action-main" disabled={sending || !draft.length || draftInventoryBlocked || (terminal && !online)} onClick={handleSend}>
                {sending ? 'Validando…' : terminal ? 'Enviar a preparación' : orderMode === 'delivery' 
                  ? '🚚 Enviar domicilio a preparación'
                  : orderMode === 'quick'
                    ? '🍳 Enviar a preparación'
                    : 'Enviar nuevos productos'}
              </button>}
            </div>
          </div>

          {canCharge && (!terminal || (!draft.length && paymentAccountBalance>0.005)) && (
            <div className={terminal ? 'term-pay' : 'order-cart-payment-actions'}>
              <button
                className="btn order-split-fixed"
                disabled={sending || (terminal && !online) || !accountOrders.length || paymentAccountBalance <= 0.005}
                onClick={openSplitModal}
              >
                ✂ Dividir cuenta
              </button>
              <button
                className="btn primary order-charge-fixed"
                disabled={sending || (terminal && !online) || !accountOrders.length || paymentAccountBalance <= 0.005}
                onClick={openChargeModal}
              >
                💳 {orderMode === 'table' ? 'Cobrar mesa' : 'Cobrar pedido'}
              </button>
            </div>
          )}
        </div>
      </div>

      {showDeliveryDetails && orderMode === 'delivery' && deliveryInfo && (
        <ModalFrame className="modal open delivery-details-modal" onClick={() => setShowDeliveryDetails(false)}>
          <div className="modal-card delivery-details-card" onClick={(event) => event.stopPropagation()}>
            <div className="section-title">
              <div>
                <span className="order-context-type">DOMICILIO</span>
                <h3>{deliveryInfo.customerName || 'Cliente'}</h3>
              </div>
              <button className="btn" type="button" onClick={() => setShowDeliveryDetails(false)}>×</button>
            </div>

            <div className="delivery-details-list">
              <div>
                <span>📱 Teléfono</span>
                <b>{deliveryInfo.phone || 'No registrado'}</b>
              </div>
              <div>
                <span>📍 Dirección</span>
                <b>{deliveryInfo.address || 'No registrada'}</b>
              </div>
              <div>
                <span>Zona</span>
                <b>{[deliveryInfo.neighborhood, deliveryInfo.city].filter(Boolean).join(' · ') || 'No registrada'}</b>
              </div>
              <div>
                <span>✉ Correo</span>
                <b>{deliveryInfo.email || 'No registrado'}</b>
              </div>
              {deliveryInfo.courier && (
                <div className="delivery-details-courier">
                  <span>🛵 Domiciliario</span>
                  <b>{deliveryInfo.courier.name || 'Sin nombre'}</b>
                  <small>{deliveryInfo.courier.company || 'Sin empresa'}</small>
                  <a href={`tel:${deliveryInfo.courier.phone || ''}`}>{deliveryInfo.courier.phone || 'Sin teléfono'}</a>
                  <small>{deliveryInfo.courier.address || 'Sin dirección'}</small>
                </div>
              )}
            </div>
          </div>
        </ModalFrame>
      )}

      {showUnpaidVoidRequest && currentOrder && (
        <ModalFrame className="modal open controlled-void-modal" onClick={() => !unpaidVoidBusy && setShowUnpaidVoidRequest(false)}>
          <div className="modal-card controlled-void-card" onClick={(event) => event.stopPropagation()}>
            <div className="section-title">
              <div>
                <h3>⚠ Solicitar anulación a Cocina</h3>
                <p className="muted">La solicitud no anula nada hasta que Cocina la apruebe.</p>
              </div>
              <button className="btn" disabled={unpaidVoidBusy} onClick={() => setShowUnpaidVoidRequest(false)}>×</button>
            </div>

            <div className="void-request-product-list">
              {requestableItems.map((item) => (
                <label className="void-request-product" key={item.lineId}>
                  <input
                    type="checkbox"
                    checked={Boolean(unpaidVoidSelected[item.lineId])}
                    onChange={() => toggleUnpaidVoidLine(item.lineId)}
                  />
                  <span>
                    <b>{item.quantity} × {item.name}</b>
                    <small>{formatMoney(item.amount)}</small>
                  </span>
                </label>
              ))}
            </div>

            <label className="controlled-void-reason">
              <span>Motivo *</span>
              <textarea
                value={unpaidVoidReason}
                onChange={(event) => setUnpaidVoidReason(event.target.value)}
                placeholder="Explica por qué se solicita la anulación"
              />
            </label>

            <Feedback tone="info">
              Cocina verá la mesa/orden, los productos seleccionados, quién solicita la anulación y el motivo.
            </Feedback>

            <button className="btn primary full" disabled={unpaidVoidBusy} onClick={submitUnpaidVoidRequest}>
              {unpaidVoidBusy ? 'Enviando solicitud…' : 'Enviar solicitud a Cocina'}
            </button>
          </div>
        </ModalFrame>
      )}

      {showAccountVoid && (
        <ModalFrame className="modal open controlled-void-modal" onClick={closeAccountVoid}>
          <div className="modal-card controlled-void-card" onClick={(event) => event.stopPropagation()}>
            <div className="section-title">
              <div>
                <h3>🔐 Anular cuenta completa</h3>
                <p className="muted">La cuenta tiene un pago parcial y requiere autorización del administrador.</p>
              </div>
              <button className="btn" disabled={accountVoidBusy} onClick={closeAccountVoid}>×</button>
            </div>

            <div className="account-void-summary">
              <div><span>Total actual</span><strong>{formatMoney(tableAccountTotal)}</strong></div>
              <div><span>Pagado</span><strong>{formatMoney(tableAccountPaid)}</strong></div>
              <div><span>Saldo</span><strong>{formatMoney(tableAccountBalance)}</strong></div>
              <div className="refund"><span>Reembolso si se anula</span><strong>{formatMoney(tableAccountPaid)}</strong></div>
            </div>

            <div className="account-void-products">
              {accountVoidItems.map((item) => (
                <div key={`${item.orderId}:${item.lineId}`}>
                  <span>{item.quantity} × {item.name}</span>
                  <strong>{formatMoney(item.amount)}</strong>
                </div>
              ))}
            </div>

            <label className="controlled-void-reason">
              <span>Motivo de anulación de la cuenta *</span>
              <textarea
                value={accountVoidReason}
                disabled={Boolean(accountVoidRequestId) || accountVoidBusy}
                onChange={(event) => setAccountVoidReason(event.target.value)}
                placeholder="Explica por qué debe anularse la cuenta completa"
              />
            </label>

            {!accountVoidRequestId ? (
              <>
                <Feedback tone="warning">
                  Se enviará un código de 6 dígitos al Owner / Super Admin. El código autoriza la anulación de la cuenta completa y caduca en 10 minutos.
                </Feedback>
                <button className="btn primary full" disabled={accountVoidBusy} onClick={requestAccountVoidCode}>
                  {accountVoidBusy ? 'Enviando código…' : 'Enviar código al administrador'}
                </button>
              </>
            ) : (
              <>
                <Feedback tone="info">
                  Código enviado.
                  {accountVoidExpiresAt ? ` Válido hasta ${new Date(accountVoidExpiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : ''}
                </Feedback>

                <label className="void-code-field">
                  <span>Código de autorización</span>
                  <input
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength="6"
                    value={accountVoidCode}
                    onChange={(event) => setAccountVoidCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                  />
                </label>

                <Feedback tone="warning">
                  Al validar se anularán todos los productos de la cuenta. El importe ya pagado quedará como <b>Reembolso pendiente</b> y el administrador recibirá un correo de confirmación con el detalle.
                </Feedback>

                <button className="btn primary full" disabled={accountVoidBusy || accountVoidCode.length !== 6} onClick={confirmAccountVoidCode}>
                  {accountVoidBusy ? 'Validando…' : 'Validar código y anular cuenta'}
                </button>
              </>
            )}
          </div>
        </ModalFrame>
      )}

      {showCharge && (
        <ModalFrame className="modal open payment-checkout-modal" onClick={() => !chargeBusy && setShowCharge(false)}>
          <div className="modal-card order-payment-modal payment-checkout-card" onClick={(event) => event.stopPropagation()}>
            <div className="payment-checkout-header">
              <div>
                <span className="payment-checkout-kicker">COBRO</span>
                <h3>{paymentAccountLabel}</h3>
                <p>{orderMode === 'table' ? 'Cuenta consolidada de la mesa' : 'Pedido activo'}</p>
              </div>
              <button className="payment-close" disabled={chargeBusy} onClick={() => setShowCharge(false)}>×</button>
            </div>

            <div className="order-payment-totals payment-checkout-totals">
              <div><span>Total cuenta</span><strong>{formatMoney(paymentAccountTotal)}</strong></div>
              <div><span>Ya pagado</span><strong>{formatMoney(paymentAccountPaid)}</strong></div>
              <div className="balance"><span>Saldo pendiente</span><strong>{formatMoney(paymentAccountBalance)}</strong></div>
            </div>

            {draft.length > 0 && (
              <Feedback tone="warning">
                Hay productos sin enviar por {formatMoney(draftTotal)}. No forman parte del cobro hasta enviarlos a preparación.
              </Feedback>
            )}

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div>
                  <span>PASO 1</span>
                  <b>Valor a cobrar</b>
                </div>
                <div className="order-payment-shortcuts">
                  <button className="mini" type="button" onClick={() => setChargeAmount((paymentAccountBalance / 2).toFixed(2))}>½ saldo</button>
                  <button className="mini" type="button" onClick={() => setChargeAmount(paymentAccountBalance.toFixed(2))}>Saldo completo</button>
                </div>
              </div>
              <div className="payment-amount-field">
                <span>{state.settings.currency || ''}</span>
                <input
                  inputMode="decimal"
                  value={chargeAmount}
                  onChange={(event) => setChargeAmount(event.target.value)}
                />
              </div>
            </div>

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div>
                  <span>PASO 2</span>
                  <b>Método de pago</b>
                </div>
              </div>
              <PaymentMethodPicker
                value={chargeMethod}
                onChange={setChargeMethod}
                disabled={chargeBusy}
              />
            </div>

            {orderMode === 'delivery' && (
              <div className="payment-checkout-section">
                <div className="payment-checkout-section-head">
                  <div>
                    <span>PASO 3</span>
                    <b>Domiciliario que recogió el pedido</b>
                  </div>
                  <small>Obligatorio para domicilios</small>
                </div>
                <DeliveryCourierSelector
                  couriers={deliveryCouriers}
                  selectedId={deliveryCourierId}
                  onSelect={setDeliveryCourierId}
                  mode={deliveryCourierMode}
                  onModeChange={(mode) => {
                    setDeliveryCourierMode(mode)
                    setDeliveryCourierError('')
                  }}
                  newCourier={newDeliveryCourier}
                  onNewCourierChange={setNewDeliveryCourier}
                  loading={deliveryCourierLoading}
                  error={deliveryCourierError}
                  disabled={chargeBusy}
                />
              </div>
            )}

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div>
                  <span>{orderMode === 'delivery' ? 'PASO 4' : 'PASO 3'}</span>
                  <b>Datos de facturación</b>
                </div>
                <small>Opcional · consumidor final si no se activa</small>
              </div>
              <InvoiceCustomerFields
                value={chargeInvoiceCustomer}
                onChange={setChargeInvoiceCustomer}
                disabled={chargeBusy}
              />
            </div>

            <div className="payment-checkout-footer order-payment-confirm-footer">
              <div className="payment-confirm-summary">
                <small>{paymentMethodLabel(chargeMethod)}</small>
                <strong>{formatMoney(Number(String(chargeAmount || 0).replace(',', '.')) || 0)}</strong>
              </div>
              <button
                className="btn primary payment-confirm-button"
                disabled={chargeBusy || (orderMode === 'delivery' && deliveryCourierLoading)}
                onClick={confirmCharge}
              >
                {chargeBusy ? 'Registrando cobro…' : 'Confirmar y generar factura'}
              </button>
            </div>
          </div>
        </ModalFrame>
      )}

      {showSplit && accountOrders.length > 0 && (
        <SplitBillModal
          orders={accountOrders}
          tableText={paymentAccountLabel}
          initialInvoiceCustomer={chargeInvoiceCustomer}
          beforePayment={orderMode === 'delivery' ? ensureDeliveryCourierAssigned : null}
          deliveryCourierSection={orderMode === 'delivery' ? (
            <DeliveryCourierSelector
              couriers={deliveryCouriers}
              selectedId={deliveryCourierId}
              onSelect={setDeliveryCourierId}
              mode={deliveryCourierMode}
              onModeChange={(mode) => {
                setDeliveryCourierMode(mode)
                setDeliveryCourierError('')
              }}
              newCourier={newDeliveryCourier}
              onNewCourierChange={setNewDeliveryCourier}
              loading={deliveryCourierLoading}
              error={deliveryCourierError}
              disabled={false}
              compact
            />
          ) : null}
          onClose={() => setShowSplit(false)}
        />
      )}

      {showAllergyModal && (
        <ModalFrame className="modal open order-allergy-modal" onClick={() => !allergySaving && setShowAllergyModal(false)}>
          <div className="modal-card order-allergy-modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="section-title order-allergy-modal-head">
              <div>
                <span className="order-context-type">SEGURIDAD ALIMENTARIA</span>
                <h3>🚨 Alergias declaradas por el cliente</h3>
                <p className="muted">
                  Estas alertas acompañarán el pedido hasta Cocina/Bar y se compararán con los alérgenos registrados en cada producto.
                </p>
              </div>
              <button className="btn" type="button" disabled={allergySaving} onClick={() => setShowAllergyModal(false)}>×</button>
            </div>

            <div className="order-allergy-modal-scroll">
              <OrderAllergySelector
                catalog={allergenCatalog || []}
                value={allergyDraft}
                onChange={setAllergyDraft}
                disabled={allergySaving}
              />
            </div>

            <div className="order-allergy-modal-footer">
              <div>
                <span>{allergyDraft.length} seleccionada{allergyDraft.length === 1 ? '' : 's'}</span>
                <small>Seleccionar ninguna significa que no se ha declarado una alergia en este pedido.</small>
              </div>
              <button className="btn" type="button" disabled={allergySaving} onClick={() => setShowAllergyModal(false)}>
                Cancelar
              </button>
              <button className="btn primary" type="button" disabled={allergySaving || !allergenCatalog?.length} onClick={saveAllergySelection}>
                {allergySaving ? 'Guardando…' : 'Guardar alergias'}
              </button>
            </div>
          </div>
        </ModalFrame>
      )}

      {noteLine && (
        <ModalFrame className="modal open" onClick={e=>{if(e.type==='keydown') setNoteLine(null)}}>
          <div className="modal-card">
            <div className="section-title"><h3>Nota / modificadores</h3><button className="btn" onClick={() => setNoteLine(null)}>×</button></div>
            <p className="muted">{noteLine.name}</p>
            <textarea aria-label="Nota del producto" data-modal-autofocus="" placeholder="Sin cebolla, término medio…" value={noteText} onChange={(event) => setNoteText(event.target.value)} />
            <button className="btn primary full" onClick={() => { updateDraftNote(noteLine.draftId, noteText); setNoteLine(null) }}>Guardar nota</button>
          </div>
        </ModalFrame>
      )}

      {tableAction && (
        <ModalFrame className="modal open" onClick={e=>{if(e.type==='keydown') closeTableSelector()}}>
          <div className="modal-card">
            <div className="section-title">
              <div><h3>{tableAction === 'join' ? 'Unir otra mesa' : 'Cambiar de mesa'}</h3><p className="muted">Origen: {currentTableLabel}</p></div>
              <button className="btn" onClick={closeTableSelector}>×</button>
            </div>

            <div className="settings-form">
              <label>
                <span>1. Salón / área destino</span>
                <select value={targetZoneId} onChange={(event) => { setTargetZoneId(event.target.value); setTargetTableId('') }}>
                  <option value="">Selecciona un área</option>
                  {activeZones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name}</option>)}
                </select>
              </label>

              <label>
                <span>2. Mesa destino</span>
                <select value={targetTableId} disabled={!targetZoneId} onChange={(event) => setTargetTableId(event.target.value)}>
                  <option value="">Selecciona una mesa</option>
                  {targetTables.map((table) => {
                    const status = getTableTransferStatus(table.id)
                    return <option key={table.id} value={table.id} disabled={status === 'occupied' || status === 'unavailable'}>{availabilityIcon[status]} {table.name} — {availabilityLabel[status]}</option>
                  })}
                </select>
              </label>
            </div>

            {targetZoneId && !targetTables.length && <div className="empty-inline">No hay otras mesas activas en esta área.</div>}
            <Feedback tone="info">🟢 Libre: seleccionable · 🟡 Reservada: seleccionable con confirmación · 🔴 Ocupada: visible pero bloqueada</Feedback>
            <button className="btn primary full" disabled={!targetTableId} onClick={confirmTableAction}>{tableAction === 'join' ? 'Unir mesa seleccionada' : 'Confirmar cambio de mesa'}</button>
          </div>
        </ModalFrame>
      )}
    </section>
  )
}
