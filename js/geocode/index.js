// App geocoder: Photon for forward search (suggestions), Nominatim for reverse.
// Swap either piece by editing this file, or replace `geocoder` from a plugin.
import { geocoder as nominatim } from "./nominatim.js";
import { photon, isAbortError } from "./photon.js";

export { nominatim, photon, isAbortError };

export const geocoder = {
  id: "photon",
  search: q => photon.search(q),
  reverse: (lat, lon) => nominatim.reverse(lat, lon)
};
