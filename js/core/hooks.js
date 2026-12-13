// Tiny event bus + plugin registry. Later layers (animation, video) plug in here.
// Events emitted by the app:
//   trip:loaded    (trip)                 after import / example load (the active trip)
//   trip:changed   (trip)                 any edit (stops, via, callouts, basemap, title)
//   trip:activated (trip)                 the edited trip changed
//   collection:changed (collection)       trips added, removed, renamed, or reordered
//   route:updated  ({trip, legs})         legs = [{coords:[[lon,lat]], distance_m, duration_s}]
//   basemap:changed(id)
//   callouts:changed(trip.callouts)
export function createHooks() {
  const map = new Map();
  return {
    on(ev, fn) { if (!map.has(ev)) map.set(ev, new Set()); map.get(ev).add(fn); return () => map.get(ev).delete(fn); },
    emit(ev, payload) { for (const fn of map.get(ev) || []) { try { fn(payload); } catch (e) { console.error("[hook " + ev + "]", e); } } }
  };
}

// Plugin shape: { id: string, label?: string, setup(ctx) -> void | { teardown() } }
// ctx = { map (Leaflet), hooks, getTrip(), setTrip(trip), getRouteLegs(), routers, basemaps, callouts }
export function createPluginRegistry(ctxFactory) {
  const plugins = new Map();
  return {
    register(plugin) {
      if (!plugin || !plugin.id || typeof plugin.setup !== "function") throw new Error("plugin needs {id, setup(ctx)}");
      if (plugins.has(plugin.id)) plugins.get(plugin.id).instance?.teardown?.();
      const instance = plugin.setup(ctxFactory()) || null;
      plugins.set(plugin.id, { plugin, instance });
      return plugin.id;
    },
    list() { return [...plugins.keys()]; }
  };
}
