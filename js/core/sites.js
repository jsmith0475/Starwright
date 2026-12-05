// The home world's built sites: launch pad, runway, return pad, landing barge (with its deck) and catch tower.
// Pure simulation (no DOM). The numbers are data (js/core/systemdata.js: STOCK_SITES); this turns them into
// body-fixed sites on the home body. Does not import bodies.js.
import { Vector3 } from '../lib/three.module.min.js';
import { TOWER, BARGE } from './systemdata.js';

export { TOWER, BARGE };

/**
 * Build the sites of `home` (a Body) from site data (STOCK_SITES' shape). Sets home.sites, home.decks (when there
 * is a barge) and home.launchSite (the pad), and returns the sites object. Every entry is optional.
 */
export function buildSites(home, siteData) {
  const R = home.radius;
  const site = (east, north, extra) => {
    const lat = north / R, lon = east / R;
    return { lat, lon, dir: home.dirFromLatLon(lat, lon), ...extra };
  };
  const sites = {};
  // Local frame at the pad: +X east, +Z south. The runway's `lat/lon/dir` is its west threshold; it runs `length`
  // metres due east from there. `start` is where a vessel stands to begin its roll, 100 m in.
  const P = siteData.pad, W = siteData.runway, L = siteData.landing, G = siteData.barge, T = siteData.tower;
  if (P) sites.pad = { lat: 0, lon: 0, dir: new Vector3(1, 0, 0), name: P.name };
  if (W) {
    const runway = site(W.east, W.north, { heading: W.heading, length: W.length, width: W.width, name: W.name });
    runway.start = site(W.startEast, W.north, { heading: W.heading, name: runway.name });
    runway.center = site(W.centerEast, W.north, {});
    sites.runway = runway;
  }
  if (L) sites.landing = site(L.east, L.north, { name: L.name, radius: L.radius });
  if (G) {
    // The deck is solid to the physics (Body.deckAt); on Verda the sea bed there is about 470 m down.
    const B = G.hull;
    const barge = site(B.east, G.north, { name: G.name, deck: true });
    const up = barge.dir, east = new Vector3().crossVectors(new Vector3(0, 1, 0), up).normalize(), north = new Vector3().crossVectors(up, east).normalize();
    const hd = (90 - B.heading) * Math.PI / 180;                    // the long side runs along `heading` (90 = east)
    home.decks = [{ site: barge, dir: up, east, north, cosH: Math.cos(hd), sinH: Math.sin(hd), length: B.length, width: B.width,
      top: home.seaLevel + B.freeboard, cosReach: Math.cos(Math.hypot(B.length, B.width) / R) }];
    barge.top = home.decks[0].top; barge.length = B.length; barge.width = B.width; barge.heading = B.heading;
    sites.barge = barge;
  }
  // The catch tower and its launch mount: where a stack with catch pins lifts off, and where its stages come back to.
  if (T) sites.tower = site(T.spec.east, T.spec.north, { name: T.name, catch: true, cosNear: Math.cos(T.near / R) });
  home.sites = sites;
  home.launchSite = sites.pad || null;
  return sites;
}
