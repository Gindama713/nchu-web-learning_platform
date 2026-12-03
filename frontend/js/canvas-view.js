export const clampZoom = value => Math.max(.02, Math.min(3, value))
export function anchoredZoom(view, target, anchor) {
  const zoom = clampZoom(target), ratio = zoom / view.zoom
  return { zoom, left: Math.max(0, (view.left + anchor.x) * ratio - anchor.x),
    top: Math.max(0, (view.top + anchor.y) * ratio - anchor.y) }
}
export function fitRegion(region, width, height) {
  const zoom = clampZoom(Math.min(1.2, (width - 48) / Math.max(1, region.width), (height - 48) / Math.max(1, region.height)))
  return { zoom, left: Math.max(0,(region.x+region.width/2)*zoom-width/2),
    top: Math.max(0,(region.y+region.height/2)*zoom-height/2) }
}
