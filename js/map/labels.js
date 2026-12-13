// Which stop names to draw, and how large. Endpoints stay; intermediate names drop
// as you zoom out so a long trip does not cover the map.
export function labelFontPx(zoom) {
  if (zoom >= 10) return 20;
  if (zoom >= 8) return 16;
  if (zoom >= 6) return 13;
  return 11;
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
