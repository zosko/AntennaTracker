/*
 * Tracker model - a JavaScript mirror of antenna_tracker/antenna_tracker.ino.
 * Same parsing rules, home logic, flip mode, hysteresis and servo slew, so the map
 * simulator can show what the real tracker will do with the lines it receives.
 * Works in the browser (window.TrackerModel) and in Node (module.exports) for tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TrackerModel = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const M_PER_DEG = 111320.0;
  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function wrap180(a) {
    while (a > 180) a -= 360;
    while (a < -180) a += 360;
    return a;
  }
  function wrap360(a) {
    return ((a % 360) + 360) % 360;
  }

  // Settings that are also constants at the top of the sketch.
  const DEFAULTS = {
    panCenter: 0,          // PAN_CENTER_BEARING
    panReverse: false,     // PAN_REVERSE
    tiltReverse: false,    // TILT_REVERSE
    tiltZero: 0,           // TILT_ZERO_ANGLE
    fullCircle: true,      // FULL_CIRCLE
    flipHyst: 5,           // FLIP_HYST
    minDistance: 5,        // MIN_DISTANCE_M
    maxSlew: 90,           // MAX_SLEW_DPS
    minSats: 6,            // MIN_SATS
    homeSamples: 10,       // HOME_SAMPLES
  };

  // ---- geometry helpers (same flat-earth maths as the sketch) --------------------
  function toLocal(home, lat, lon) {
    return {
      north: (lat - home.lat) * M_PER_DEG,
      east: (lon - home.lon) * M_PER_DEG * Math.cos(rad(home.lat)),
    };
  }
  function toLatLon(home, north, east) {
    return {
      lat: home.lat + north / M_PER_DEG,
      lon: home.lon + east / (M_PER_DEG * Math.cos(rad(home.lat))),
    };
  }
  function destination(home, azDeg, distM) {
    return toLatLon(home, distM * Math.cos(rad(azDeg)), distM * Math.sin(rad(azDeg)));
  }
  // distance / bearing / elevation of a point (lat, lon, up metres above home)
  function geometry(home, lat, lon, up) {
    const { north, east } = toLocal(home, lat, lon);
    const dist = Math.hypot(north, east);
    return {
      north, east, dist,
      bearing: wrap360(deg(Math.atan2(east, north))),
      elev: deg(Math.atan2(up, dist)),
    };
  }

  // angle between two directions given as (azimuth, elevation) in degrees
  function angleBetween(az1, el1, az2, el2) {
    const v = (az, el) => [Math.cos(rad(el)) * Math.sin(rad(az)), Math.cos(rad(el)) * Math.cos(rad(az)), Math.sin(rad(el))];
    const a = v(az1, el1), b = v(az2, el2);
    return deg(Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1)));
  }

  // where the antenna really points for given servo angles
  function pointing(cfg, pan, tilt) {
    const relPan = (pan - 90) * (cfg.panReverse ? -1 : 1);
    const tiltAng = cfg.tiltReverse ? cfg.tiltZero - tilt : tilt - cfg.tiltZero;   // 0..180
    if (tiltAng <= 90) return { az: wrap360(cfg.panCenter + relPan), elev: tiltAng, flipped: false };
    return { az: wrap360(cfg.panCenter + relPan + 180), elev: 180 - tiltAng, flipped: true };
  }

  // ---- line parsing, the way the sketch does it ----------------------------------
  // returns {sats, lat, lon, alt} or null when the sketch would drop the line
  function parseE7(s) {
    const m = /^([+-]?)(\d+)(?:\.(\d*))?/.exec(s);
    if (!m) return null;
    const frac = ((m[3] || "") + "0000000").slice(0, 7);
    const v = parseInt(m[2], 10) * 1e7 + parseInt(frac, 10);
    return m[1] === "-" ? -v : v;
  }
  function parseLine(line) {
    const parts = line.split(",");
    if (parts.length < 4) return null;
    const f = [parts[0], parts[1], parts[2], parts.slice(3).join(",")];
    const latE7 = parseE7(f[1]);
    const lonE7 = parseE7(f[2]);
    if (latE7 === null || lonE7 === null) return null;
    const sats = parseInt(f[0], 10) || 0;
    const alt = parseFloat(f[3]) || 0;
    return { sats, latE7, lonE7, alt };
  }

  // ---- virtual tracker -----------------------------------------------------------
  class VirtualTracker {
    constructor(cfg) {
      this.cfg = Object.assign({}, DEFAULTS, cfg || {});
      this.reset();
    }
    reset() {
      this.homeSet = false;
      this.homeCount = 0;
      this.sum = { lat: 0, lon: 0, alt: 0 };
      this.home = null;                 // {lat, lon, alt} in degrees / metres
      this.flipped = false;
      this.pan = 90; this.tilt = this.cfg.tiltZero;
      this.panTarget = 90; this.tiltTarget = this.cfg.tiltZero;
      this.status = "waiting for home";
    }
    setHome(lat, lon, alt) {
      this.home = { lat, lon, alt };
      this.homeSet = true;
      this.status = "home set";
    }

    // Feed one telemetry line. Returns a short human readable result.
    receive(line) {
      const c = this.cfg;
      const p = parseLine(line.trim());
      if (!p) return (this.status = "line dropped (bad format)");
      if (p.sats < c.minSats) return (this.status = "ignored (sats " + p.sats + " < " + c.minSats + ")");
      if (p.latE7 === 0 && p.lonE7 === 0) return (this.status = "ignored (0,0 position)");
      const lat = p.latE7 / 1e7, lon = p.lonE7 / 1e7;

      if (!this.homeSet) {
        this.sum.lat += lat; this.sum.lon += lon; this.sum.alt += p.alt;
        if (++this.homeCount >= c.homeSamples) {
          this.setHome(this.sum.lat / this.homeCount, this.sum.lon / this.homeCount, this.sum.alt / this.homeCount);
        } else {
          this.status = "averaging home " + this.homeCount + "/" + c.homeSamples;
        }
        return this.status;
      }
      this.aim(lat, lon, p.alt);
      return (this.status = "tracking");
    }

    aim(lat, lon, alt) {
      const c = this.cfg;
      const g = geometry(this.home, lat, lon, alt - this.home.alt);
      const elev = clamp(g.elev, 0, 90);
      if (g.dist >= c.minDistance) {
        const relN = wrap180(g.bearing - c.panCenter);
        const relF = wrap180(relN + 180);
        if (c.fullCircle) {
          if (!this.flipped && Math.abs(relN) > 90 + c.flipHyst) this.flipped = true;
          else if (this.flipped && Math.abs(relF) > 90 + c.flipHyst) this.flipped = false;
        } else {
          this.flipped = false;
        }
        const rel = clamp(this.flipped ? relF : relN, -90, 90);
        this.panTarget = 90 + (c.panReverse ? -rel : rel);
      }
      const ang = this.flipped ? 180 - elev : elev;
      this.tiltTarget = clamp(c.tiltReverse ? c.tiltZero - ang : c.tiltZero + ang, 0, 180);
      this.last = { dist: g.dist, bearing: g.bearing, elev, flipped: this.flipped };
    }

    // advance the servos (slew limited like the sketch)
    step(dt) {
      const m = this.cfg.maxSlew * dt;
      const mv = (cur, tgt) => cur + clamp(tgt - cur, -m, m);
      this.pan = mv(this.pan, this.panTarget);
      this.tilt = mv(this.tilt, this.tiltTarget);
    }
  }

  return {
    M_PER_DEG, DEFAULTS, VirtualTracker,
    wrap180, wrap360, clamp, rad, deg,
    toLocal, toLatLon, destination, geometry, angleBetween, pointing, parseLine, parseE7,
  };
});
