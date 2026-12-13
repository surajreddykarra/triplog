// Callout providers: the hook where automatic landmark detection plugs in later.
// Provider shape:
//   { id: "wikidata-terrain", label: "Suggest landmarks",
//     async suggest({ trip, routeCoords /* [[lon,lat],...] whole trip */, max }) -> CalloutItem[] }
// Returned items use the same shape as trip.callouts.items (see SCHEMA.md); set source: "auto:<provider id>".
// The app shows one "Suggest" button per registered provider, merges results by id/title, and
// never adds more than "max" items. v1 ships with NO auto provider: callouts come from the JSON or are added by hand.
const providers = new Map();
export const calloutProviders = {
  register(p) { if (!p.id || typeof p.suggest !== "function") throw new Error("provider needs {id, suggest()}"); providers.set(p.id, p); },
  list() { return [...providers.values()]; },
  get(id) { return providers.get(id); }
};
