const edges = ['left', 'right', 'top', 'bottom']
const clamp = (n, low, high) => Math.min(high, Math.max(low, n))

// Persist a fraction along one edge, never pixels tied to a specific screen.
export function homePreference(value) {
  return {
    edge: edges.includes(value?.edge) ? value.edge : 'right',
    fraction: Number.isFinite(value?.fraction) ? clamp(value.fraction, 0, 1) : 0.6,
    hidden: value?.hidden === true,
  }
}

export function homeBounds(width, height, size, top, bottom) {
  const x = Math.max(0, width - size)
  const y = Math.max(0, height - size)
  const inset = Math.min(8, x / 2, y / 2)
  // Keep the shortcut reachable even with a keyboard in a short split window.
  if (bottom - top < size + 2 * inset) { top = 0; bottom = height }
  return { left: inset, right: x - inset, top: top + inset, bottom: Math.max(top + inset, bottom - size - inset) }
}

export function homePosition(bounds, dock) {
  const { left, right, top, bottom } = bounds
  return {
    x: dock.edge === 'left' ? left : dock.edge === 'right' ? right : left + dock.fraction * (right - left),
    y: dock.edge === 'top' ? top : dock.edge === 'bottom' ? bottom : top + dock.fraction * (bottom - top),
  }
}

export function homePoint(bounds, x, y) {
  return { x: clamp(x, bounds.left, bounds.right), y: clamp(y, bounds.top, bounds.bottom) }
}

export function nearestHomeEdge(bounds, point) {
  const { left, right, top, bottom } = bounds
  const { x, y } = homePoint(bounds, point.x, point.y)
  const distances = [x - left, right - x, y - top, bottom - y]
  const index = distances.indexOf(Math.min(...distances))
  const fraction = index < 2 ? (y - top) / (bottom - top || 1) : (x - left) / (right - left || 1)
  return homePreference({ edge:edges[index], fraction })
}
