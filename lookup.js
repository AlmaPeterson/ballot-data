/*
 * lookup.js: find the districts, seats and candidates for a map point, in the browser.
 * No outside libraries and no server: it reads the JSON and GeoJSON files next to it.
 * The point never leaves the page (nothing is sent anywhere).
 *
 * Use as a plain script:
 *   <script src="lookup.js"></script>
 *   BallotData.findDistricts(40.7774, -111.8882).then(function (r) { console.log(r.districts); });
 * Or as a module: import "./lookup.js"; then use window.BallotData. In Node 18+: require("./lookup.js").
 *
 * findDistricts(lat, lng, {baseUrl, asOf, fetch}) returns
 *   {input_type, coordinates, as_of, districts, offices, candidates, warnings, warning_codes,
 *    boundary_distance_m}
 * shaped like the live API's /v1/lookup (decision 019). Maps are full detail, but a phone location can be off by
 * several meters, so when the point is within 20 m of any boundary line it tested, a "near_boundary" warning is
 * added. Near a district line, confirm with the official lookup at https://votesearch.utah.gov.
 */
(function (root) {
  "use strict";

  var NEAR_METERS = 20;
  var LEVEL_ORDER = { federal: 0, state: 1, local: 2 };
  var NO_COVERAGE = "No districts found at this location. Coverage is currently Utah only.";
  var BALLOT_RECORD =
    "Districts come from official boundary maps. A voter's official ballot is set by their voter registration " +
    "record, which can occasionally differ. Confirm your ballot at https://vote.utah.gov.";
  var NEAR_BOUNDARY =
    "This location is within " + NEAR_METERS + " meters of a district boundary. A phone location or a map line can " +
    "be off by that much, so the districts listed may be wrong. Confirm with the official lookup at " +
    "https://votesearch.utah.gov.";

  // The folder this script was loaded from (works for a plain <script src>), used when no baseUrl is given.
  var SCRIPT_BASE = "";
  try {
    if (typeof document !== "undefined" && document.currentScript && document.currentScript.src) {
      SCRIPT_BASE = document.currentScript.src.replace(/[^\/]*([?#].*)?$/, "");
    }
  } catch (e) {
    SCRIPT_BASE = "";
  }

  var cache = {};

  function withSlash(url) {
    return url && url.charAt(url.length - 1) !== "/" ? url + "/" : url;
  }

  function getJson(base, path, fetchFn) {
    return fetchFn(base + path).then(function (r) {
      if (!r.ok) throw new Error("Could not load " + path + " (HTTP " + r.status + ")");
      return r.json();
    });
  }

  function load(base, fetchFn) {
    if (cache[base]) return cache[base];
    var p = Promise.all([
      getJson(base, "v1/districts.json", fetchFn),
      getJson(base, "v1/seats.json", fetchFn),
      getJson(base, "v1/candidates.json", fetchFn),
    ]).then(function (parts) {
      var districts = parts[0];
      var byId = {};
      var types = {};
      districts.forEach(function (d) {
        byId[d.id] = d;
        types[d.type] = true;
      });
      var maps = Object.keys(types).sort().map(function (t) {
        return getJson(base, "v1/maps/" + t + ".geojson", fetchFn);
      });
      return Promise.all(maps).then(function (collections) {
        var features = [];
        collections.forEach(function (fc) {
          fc.features.forEach(function (f) {
            features.push(prepare(f));
          });
        });
        return { districts: districts, byId: byId, seats: parts[1], candidates: parts[2], features: features };
      });
    });
    p.catch(function () {
      delete cache[base];
    });
    cache[base] = p;
    return p;
  }

  // Polygons as arrays of rings ([lng, lat] pairs) plus a bounding box.
  function prepare(feature) {
    var g = feature.geometry;
    var polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    polys.forEach(function (poly) {
      poly[0].forEach(function (pt) {
        if (pt[0] < minX) minX = pt[0];
        if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minY) minY = pt[1];
        if (pt[1] > maxY) maxY = pt[1];
      });
    });
    return { props: feature.properties, polys: polys, bbox: [minX, minY, maxX, maxY] };
  }

  // Ray casting. Works on one ring of [lng, lat] points.
  function inRing(x, y, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  // A polygon is its outer ring minus its holes. A multipolygon is any of its polygons.
  function inPolygons(x, y, polys) {
    for (var p = 0; p < polys.length; p++) {
      var poly = polys[p];
      if (!inRing(x, y, poly[0])) continue;
      var hole = false;
      for (var h = 1; h < poly.length; h++) {
        if (inRing(x, y, poly[h])) {
          hole = true;
          break;
        }
      }
      if (!hole) return true;
    }
    return false;
  }

  // Shortest distance in meters from the point to any line of the polygons (outer rings and holes).
  // Uses a flat local approximation, accurate to well under a meter over a few hundred meters.
  function distanceToLines(x, y, polys) {
    var ky = 110540;
    var kx = 111320 * Math.cos((y * Math.PI) / 180);
    var best = Infinity;
    polys.forEach(function (poly) {
      poly.forEach(function (ring) {
        for (var i = 1; i < ring.length; i++) {
          var ax = (ring[i - 1][0] - x) * kx, ay = (ring[i - 1][1] - y) * ky;
          var bx = (ring[i][0] - x) * kx, by = (ring[i][1] - y) * ky;
          // Quick reject: the whole segment is farther than the best so far on one side.
          var lim = Math.min(best, 1e9);
          if ((ax > lim && bx > lim) || (ax < -lim && bx < -lim) || (ay > lim && by > lim) || (ay < -lim && by < -lim))
            continue;
          var dx = bx - ax, dy = by - ay;
          var len2 = dx * dx + dy * dy;
          var t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
          var px = ax + t * dx, py = ay + t * dy;
          var d = Math.sqrt(px * px + py * py);
          if (d < best) best = d;
        }
      });
    });
    return best;
  }

  function today() {
    return new Date().toISOString().slice(0, 10);
  }

  function inEffect(props, asOf) {
    return props.effective_from <= asOf && (!props.effective_to || props.effective_to >= asOf);
  }

  // Same rule as the API: per district, the nearest upcoming election, else the most recent one held.
  function chooseCandidacies(candidacies, districtIds, asOf) {
    var perDistrict = {};
    candidacies.forEach(function (c) {
      if (districtIds[c.district_id]) (perDistrict[c.district_id] = perDistrict[c.district_id] || []).push(c);
    });
    var out = [];
    Object.keys(perDistrict).forEach(function (id) {
      var dates = perDistrict[id].map(function (c) {
        return c.election.election_date;
      });
      var upcoming = dates.filter(function (d) { return d >= asOf; }).sort();
      var chosen = upcoming.length ? upcoming[0] : dates.slice().sort().pop();
      perDistrict[id].forEach(function (c) {
        if (c.election.election_date === chosen) out.push(c);
      });
    });
    out.sort(function (a, b) {
      if (a.office_code !== b.office_code) return a.office_code < b.office_code ? -1 : 1;
      return a.candidate_name < b.candidate_name ? -1 : a.candidate_name > b.candidate_name ? 1 : 0;
    });
    return out;
  }

  function findDistricts(lat, lng, options) {
    options = options || {};
    lat = Number(lat);
    lng = Number(lng);
    if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return Promise.reject(new Error("lat or lng is not a valid coordinate"));
    }
    var fetchFn = options.fetch || (typeof fetch === "function" ? fetch.bind(root) : null);
    if (!fetchFn) return Promise.reject(new Error("No fetch available; pass options.fetch"));
    var base = withSlash(options.baseUrl !== undefined ? options.baseUrl : SCRIPT_BASE);
    var asOf = options.asOf || today();

    return load(base, fetchFn).then(function (data) {
      var margin = 0.001; // degrees: a bounding-box margin comfortably over 20 m
      var matched = [];
      var nearest = Infinity;
      data.features.forEach(function (f) {
        if (!inEffect(f.props, asOf)) return;
        var b = f.bbox;
        if (lng < b[0] - margin || lng > b[2] + margin || lat < b[1] - margin || lat > b[3] + margin) return;
        if (inPolygons(lng, lat, f.polys)) matched.push(f.props.id);
        var d = distanceToLines(lng, lat, f.polys);
        if (d < nearest) nearest = d;
      });
      var districts = matched
        .map(function (id) { return data.byId[id]; })
        .filter(Boolean)
        .sort(function (a, b) {
          var la = LEVEL_ORDER[a.level] === undefined ? 9 : LEVEL_ORDER[a.level];
          var lb = LEVEL_ORDER[b.level] === undefined ? 9 : LEVEL_ORDER[b.level];
          if (la !== lb) return la - lb;
          return a.type < b.type ? -1 : a.type > b.type ? 1 : 0;
        });
      var ids = {};
      districts.forEach(function (d) { ids[d.id] = true; });

      var offices = data.seats
        .filter(function (s) { return ids[s.district_id]; })
        .sort(function (a, b) {
          var k1 = a.level + "|" + a.office_code + "|" + a.seat;
          var k2 = b.level + "|" + b.office_code + "|" + b.seat;
          return k1 < k2 ? -1 : k1 > k2 ? 1 : 0;
        });
      var candidates = chooseCandidacies(data.candidates, ids, asOf);

      var warnings = districts.length ? [BALLOT_RECORD] : [NO_COVERAGE];
      var codes = districts.length ? ["ballot_record_may_differ"] : ["no_coverage"];
      var near = nearest <= NEAR_METERS;
      if (near) {
        warnings.push(NEAR_BOUNDARY);
        codes.push("near_boundary");
      }
      return {
        input_type: "coordinates",
        coordinates: { lat: lat, lng: lng },
        as_of: asOf,
        districts: districts,
        offices: offices,
        candidates: candidates,
        warnings: warnings,
        warning_codes: codes,
        boundary_distance_m: isFinite(nearest) ? Math.round(nearest * 10) / 10 : null,
      };
    });
  }

  var api = { findDistricts: findDistricts, NEAR_BOUNDARY_METERS: NEAR_METERS };
  root.BallotData = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
