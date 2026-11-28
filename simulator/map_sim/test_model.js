// node test_model.js  - checks the JS tracker model against the behaviour of the sketch
const M = require("./model.js");
let fails = 0;
const eq = (name, got, want, tol = 0.05) => {
  const ok = typeof want === "number" ? Math.abs(got - want) <= tol : got === want;
  if (!ok) fails++;
  console.log((ok ? "PASS  " : "FAIL  ") + name + "  got=" + JSON.stringify(got) + " want=" + JSON.stringify(want));
};
const home = { lat: 45, lon: 19, alt: 120 };
const line = (sats, g, up) => {
  const p = M.toLatLon(home, g.n, g.e);
  return sats + "," + p.lat.toFixed(6) + "," + p.lon.toFixed(6) + "," + (home.alt + up).toFixed(1);
};
const polar = (brg, d) => ({ n: d * Math.cos(M.rad(brg)), e: d * Math.sin(M.rad(brg)) });

// parsing (prefix parsing like parseE7/atof in the sketch)
let p = M.parseLine("9,45.123456,19.123456,152.4");
eq("parse lat", p.latE7, 451234560, 0); eq("parse lon", p.lonE7, 191234560, 0); eq("parse alt", p.alt, 152.4);
p = M.parseLine("5,44.999994,19#@!.000006,120.0");
eq("glitch lon keeps prefix", p.lonE7, 190000000, 0);
eq("short line dropped", M.parseLine("abc"), null);
eq("negative coords", M.parseLine("8,-33.5,-70.25,10").latE7, -335000000, 0);

// home logic
let t = new M.VirtualTracker();
for (let i = 0; i < 20; i++) t.receive("0,0.000000,0.000000,0.0");
eq("no fix: home not set", t.homeSet, false);
for (let i = 0; i < 20; i++) t.receive(line(5, { n: 0, e: 0 }, 0));
eq("weak fix (5 sats): home not set", t.homeSet, false);
for (let i = 0; i < 9; i++) t.receive(line(9, { n: 0, e: 0 }, 0));
eq("9 good frames: not yet", t.homeSet, false);
t.receive(line(9, { n: 0, e: 0 }, 0));
eq("10th good frame: home set", t.homeSet, true);
eq("home lat", t.home.lat, 45, 1e-6); eq("home alt", t.home.alt, 120, 0.05);

// flip mode, same numbers as plane_sim.py orbit output (centre 0, radius 300, up 100)
const track = (brg) => { t.receive(line(9, polar(brg, 300), 100)); return { pan: t.panTarget, tilt: t.tiltTarget, fl: t.flipped }; };
let r = track(0);   eq("brg 0   pan", r.pan, 90);  eq("brg 0   tilt", r.tilt, 18.43);
r = track(90);      eq("brg 90  pan", r.pan, 180); eq("brg 90  flipped", r.fl, false);
r = track(94);      eq("brg 94 still not flipped (hyst)", r.fl, false);
r = track(96);      eq("brg 96 flips (> 90 + 5)", r.fl, true);
r = track(90);      eq("brg 90 stays flipped (needs rear > 95 to unflip)", r.fl, true);
r = track(108);     eq("brg 108 flipped", r.fl, true); eq("brg 108 pan", r.pan, 18); eq("brg 108 tilt", r.tilt, 161.57);
r = track(180);     eq("brg 180 pan", r.pan, 90); eq("brg 180 tilt", r.tilt, 161.57);
r = track(270);     eq("brg 270 flipped", r.fl, true); eq("brg 270 pan", r.pan, 180);
r = track(288);     eq("brg 288 unflipped", r.fl, false); eq("brg 288 pan", r.pan, 18); eq("brg 288 tilt", r.tilt, 18.43);

// min distance holds pan, tilt still follows
t.receive(line(9, polar(45, 300), 100)); const panBefore = t.panTarget;
t.receive(line(9, polar(200, 2), 50));
eq("within 5 m: pan held", t.panTarget, panBefore, 0);
eq("near overhead tilt (2 m away, 50 m up)", t.tiltTarget, 87.7, 0.1);

// below horizon is held at horizontal
t.receive(line(9, polar(0, 300), -50)); eq("below horizon tilt", t.tiltTarget, 0);

// no-flip mode clamps
t = new M.VirtualTracker({ fullCircle: false }); t.setHome(45, 19, 120);
t.receive(line(9, polar(180, 300), 100)); eq("no-flip: pan clamps", t.panTarget, 180); eq("no-flip: tilt", t.tiltTarget, 18.43);

// slew
t = new M.VirtualTracker(); t.setHome(45, 19, 120); t.receive(line(9, polar(90, 300), 0));
t.step(0.5); eq("slew 0.5 s = 45 deg", t.pan, 135);

// pointing model
const c = M.DEFAULTS;
let pt = M.pointing(c, 18, 161.57); eq("pointing az (flipped)", pt.az, 108, 0.1); eq("pointing elev", pt.elev, 18.43, 0.1); eq("flipped flag", pt.flipped, true);
pt = M.pointing(c, 90, 30); eq("pointing front", pt.az, 0); eq("front elev", pt.elev, 30);

console.log(fails ? "\n" + fails + " FAILED" : "\nALL OK");
process.exit(fails ? 1 : 0);
