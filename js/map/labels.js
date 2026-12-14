// Which stop names to draw, and how large. Endpoints stay; intermediate names drop
// as you zoom out so a long trip does not cover the map.
export function labelFontPx(zoom) {
  if (zoom >= 10) return 20;
  if (zoom >= 8) return 16;
  if (zoom >= 6) return 13;
  return 11;
}

// boxes: {id, priority, x, y, w, h, force}. Lower priority wins. Hovered labels (force) always stay.
export function pickVisibleLabels(items) {
  const hidden = new Set();
  const kept = [];
  const ordered = [...items].sort((a, b) => (a.priority - b.priority) || (a.x - b.x));
  const hit = (a, b) => !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
  for (const it of ordered) {
    if (it.force || !kept.some(k => hit(k, it))) kept.push(it);
    else hidden.add(it.id);
  }
  return hidden;
}

export function labeledStopIndexes(count, zoom) {
  if (count <= 0) return [];
  const cap = zoom >= 9 ? count : zoom >= 7 ? Math.min(count, 8) : zoom >= 5 ? Math.min(count, 4) : Math.min(count, 2);
  if (cap >= count) return Array.from({ length: count }, (_, i) => i);
  const idx = new Set([0, count - 1]);
  const slots = Math.max(0, cap - idx.size);
  for (let s = 1; s <= slots; s++) idx.add(Math.round((s * (count - 1)) / (slots + 1)));
  return [...idx].sort((a, b) => a - b);
}
