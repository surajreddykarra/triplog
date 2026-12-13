// Photo callout layer (Vox-style polaroids). Pure rendering: reads trip.callouts, never mutates it.
export function createCalloutLayer(L, map) {
  const group = L.layerGroup().addTo(map);
  function rot(id) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0; return ((Math.abs(h) % 9) - 4) * 0.8; }
  function side(id) { let h = 7; for (const c of id) h = (h * 17 + c.charCodeAt(0)) | 0; return Math.abs(h) % 2 ? "r" : "l"; }
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function card(it) {
    const img = it.image?.url ? '<img src="' + esc(it.image.url) + '" alt="' + esc(it.title) + '" referrerpolicy="no-referrer" loading="lazy">' : "";
    const credit = it.image ? [it.image.credit, it.image.license].filter(Boolean).join(" · ") : "";
    const creditHtml = credit ? '<div class="co-credit">' + (it.image.source_url ? '<a href="' + esc(it.image.source_url) + '" target="_blank" rel="noopener">' + esc(credit) + "</a>" : esc(credit)) + "</div>" : "";
    return '<div class="co co-' + side(it.id) + '" data-id="' + esc(it.id) + '"><div class="co-dot"></div><div class="co-line"></div>' +
      '<div class="co-card" style="transform:rotate(' + rot(it.id) + 'deg)">' + img +
      '<div class="co-title">' + esc(it.title) + "</div>" + (it.caption ? '<div class="co-cap">' + esc(it.caption) + "</div>" : "") + creditHtml + "</div></div>";
  }
  return {
    render(callouts) {
      group.clearLayers();
      if (!callouts || callouts.enabled === false) return;
      for (const it of callouts.items) {
        if (it.visible === false) continue;
        const icon = L.divIcon({ className: "co-icon", html: card(it), iconSize: [0, 0], iconAnchor: [0, 0] });
        L.marker([it.lat, it.lon], { icon, interactive: false, keyboard: false, zIndexOffset: -1000 }).addTo(group);
      }
    },
    count() { return group.getLayers().length; },
    group
  };
}
