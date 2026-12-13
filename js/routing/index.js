// Router registry. Add a provider with routers.register(id, factory) where factory(tripRouting) -> router.
import { createOsrmRouter, createStraightRouter } from "./osrm.js";
const factories = new Map([
  ["osrm", cfg => createOsrmRouter({ server: cfg.server, profile: cfg.profile })],
  ["straight", () => createStraightRouter()],
]);
export const routers = {
  register(id, factory) { factories.set(id, factory); },
  ids() { return [...factories.keys()]; },
  create(cfg) { const f = factories.get(cfg.provider); if (!f) throw new Error("unknown routing provider " + cfg.provider); return f(cfg); }
};
