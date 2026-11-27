/* Antenna tracker map simulator - UI.  Logic of the tracker itself lives in model.js. */
(function () {
  "use strict";
  const M = window.TrackerModel;
  const $ = (id) => document.getElementById(id);

  if (typeof L === "undefined") {
    $("map").innerHTML = '<p style="padding:20px">Could not load the Leaflet map library (needs internet access to cdnjs.cloudflare.com). Check your connection and reload.</p>';
    return;
  }

  // ------------------------------------------------------------------ state
  const cfg = Object.assign({}, M.DEFAULTS);                 // live tracker settings (shared with model)
  const tracker = new M.VirtualTracker(cfg);
  tracker.cfg = cfg;

  const home = { lat: 45.0, lon: 19.0, alt: 120 };
  const plane = { lat: 0, lon: 0, up: 100, heading: 45 };
  const flight = { running: false, t0: 0, phase: "idle", orbitAng: 0, target: null };
  const link = { mode: "preview", connected: true, readyAt: 0, send: null, close: null };
  let txCount = 0;
  let lastHeadingPos = null;
  let emitTimer = null;
  let tick = 0;
  let draggingPlane = false;

  const PERSIST = ["linkMode", "baud", "skipHome", "mode", "alt", "speed", "radius", "sats", "noise", "glitch", "rate",
                   "panCenter", "fullCircle", "panReverse", "tiltReverse", "tiltZero", "maxSlew", "homeLat", "homeLon", "homeAlt"];

  // ------------------------------------------------------------------ map
  const map = L.map("map").setView([home.lat, home.lon], 15);
  const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" });
  const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Tiles &copy; Esri" });
  osm.addTo(map);
  L.control.layers({ Street: osm, Satellite: sat }).addTo(map);
  L.control.scale({ imperial: false }).addTo(map);

  const ll = (p) => [p.lat, p.lon];
  const rings = [250, 500, 1000, 2000].map((r) => L.circle(ll(home), { radius: r, color: "#667085", weight: 1, fill: false, dashArray: "2 6", interactive: false }).addTo(map));
  const wedgeFront = L.polygon([], { color: "#1a9a4a", weight: 1, fillOpacity: 0.09, interactive: false }).addTo(map);
  const wedgeRear = L.polygon([], { color: "#d98a00", weight: 1, fillOpacity: 0.07, dashArray: "4 4", interactive: false }).addTo(map);
  const lineTarget = L.polyline([], { color: "#667085", weight: 2, dashArray: "4 6", interactive: false }).addTo(map);
  const beamCone = L.polygon([], { color: "#1a9a4a", weight: 1, fillOpacity: 0.28, interactive: false }).addTo(map);
  const beamLine = L.polyline([], { color: "#1a9a4a", weight: 3, interactive: false }).addTo(map);
  const targetDot = L.circleMarker([0, 0], { radius: 6, color: "#1f6feb", weight: 2, fillOpacity: 0.2, interactive: false });

  const towerIcon = L.divIcon({
    className: "", iconSize: [34, 34], iconAnchor: [17, 17],
    html: '<svg width="34" height="34" viewBox="0 0 34 34"><circle cx="17" cy="17" r="15" fill="#1f6feb" stroke="#fff" stroke-width="2"/>' +
          '<path d="M17 8 L11 26 M17 8 L23 26 M13 20 H21 M17 8 V5" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/></svg>',
  });
  const planeIcon = L.divIcon({
    className: "planeIcon", iconSize: [36, 36], iconAnchor: [18, 18],
    html: '<svg id="planeSvg" width="36" height="36" viewBox="0 0 24 24"><path fill="#e8401c" stroke="#fff" stroke-width="1" ' +
          'd="M12 1.5l1.7 7.4 8.3 4.6v2l-8.3-2.2-.6 5.3 2.4 1.8v1.4L12 21l-3.5 1.8v-1.4l2.4-1.8-.6-5.3L2 15.9v-2l8.3-4.6z"/></svg>',
  });
  const homeMarker = L.marker(ll(home), { icon: towerIcon, draggable: true, zIndexOffset: 500 }).addTo(map);
  homeMarker.bindTooltip("Tracker (home)", { className: "tip", direction: "bottom", offset: [0, 14] });
  const planeMarker = L.marker([0, 0], { icon: planeIcon, draggable: true, zIndexOffset: 1000 }).addTo(map);
  planeMarker.bindTooltip("", { className: "tip", permanent: true, direction: "right", offset: [18, 0] });

  // ------------------------------------------------------------------ helpers
  function setPlaneLatLon(lat, lon, updateHeading) {
    if (updateHeading !== false) {
      if (lastHeadingPos) {
        const d = M.toLocal(lastHeadingPos, lat, lon);
        if (Math.hypot(d.north, d.east) > 1.5) {
          plane.heading = M.wrap360(M.deg(Math.atan2(d.east, d.north)));
          lastHeadingPos = { lat, lon };
        }
      } else lastHeadingPos = { lat, lon };
    }
    plane.lat = lat; plane.lon = lon;
    if (!draggingPlane) planeMarker.setLatLng([lat, lon]);
  }
  function placePlane(bearing, dist) {
    const p = M.destination(home, bearing, dist);
    lastHeadingPos = null;
    plane.heading = M.wrap360(bearing);
    setPlaneLatLon(p.lat, p.lon, false);
  }
  function setAlt(v) {
    v = Math.max(0, Math.min(5000, Math.round(v)));
    plane.up = v;
    if (v > +$("alt").max) $("alt").max = v;
    $("alt").value = v;
    $("altVal").textContent = v + " m";
  }
  function rebuildHomeGraphics() {
    homeMarker.setLatLng(ll(home));
    rings.forEach((r) => r.setLatLng(ll(home)));
    const R = 2500, c = cfg.panCenter, front = [], rear = [];
    front.push(ll(home)); rear.push(ll(home));
    for (let a = -90; a <= 90; a += 5) front.push(ll(M.destination(home, c + a, R)));
    for (let a = 90; a <= 270; a += 5) rear.push(ll(M.destination(home, c + a, R)));
    wedgeFront.setLatLngs(front); wedgeRear.setLatLngs(rear);
  }
  function lockHome() {
    const locked = flight.running || tracker.homeSet;
    if (locked) homeMarker.dragging.disable(); else homeMarker.dragging.enable();
    ["homeLat", "homeLon", "homeAlt", "btnHomeCenter"].forEach((id) => ($(id).disabled = locked));
  }
  function gauss() {
    return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  }
  function log(line) {
    const el = $("log");
    el.textContent += line + "\n";
    const lines = el.textContent.split("\n");
    if (lines.length > 80) el.textContent = lines.slice(-60).join("\n");
    el.scrollTop = el.scrollHeight;
  }
  function chip(el, text, cls) {
    el.textContent = text;
    el.className = "chip" + (cls ? " " + cls : "");
  }

  // ------------------------------------------------------------------ UI bindings
  function bindRange(id, fmt, apply) {
    const el = $(id);
    const on = () => { $(id + "Val").textContent = fmt(+el.value); apply(+el.value); save(); };
    el.addEventListener("input", on);
    on();
  }
  function bindCheck(id, apply) {
    const el = $(id);
    el.addEventListener("change", () => { apply(el.checked); save(); });
    apply(el.checked);
  }
  function save() {
    try {
      const o = {};
      PERSIST.forEach((id) => { const e = $(id); o[id] = e.type === "checkbox" ? e.checked : e.value; });
      localStorage.setItem("aatMapSim", JSON.stringify(o));
    } catch (e) { /* ignore */ }
  }
  function load() {
    try {
      const o = JSON.parse(localStorage.getItem("aatMapSim") || "{}");
      PERSIST.forEach((id) => {
        if (!(id in o)) return;
        const e = $(id);
        if (e.type === "checkbox") e.checked = !!o[id]; else e.value = o[id];
      });
    } catch (e) { /* ignore */ }
  }
  load();

  bindRange("alt", (v) => v + " m", (v) => { plane.up = v; });
  bindRange("speed", (v) => v + " m/s", () => {});
  bindRange("radius", (v) => v + " m", () => {});
  bindRange("sats", (v) => String(v), () => {});
  bindRange("noise", (v) => v + " m", () => {});
  bindRange("glitch", (v) => Math.round(v * 100) + "%", () => {});
  bindRange("rate", (v) => v + " Hz", () => startEmitTimer());
  bindRange("panCenter", (v) => v + "°", (v) => { cfg.panCenter = v; rebuildHomeGraphics(); });
  bindRange("maxSlew", (v) => String(v), (v) => { cfg.maxSlew = v; });
  bindCheck("fullCircle", (v) => { cfg.fullCircle = v; });
  bindCheck("panReverse", (v) => { cfg.panReverse = v; });
  bindCheck("tiltReverse", (v) => { cfg.tiltReverse = v; });
  $("tiltZero").addEventListener("input", () => { cfg.tiltZero = +$("tiltZero").value || 0; save(); });
  cfg.tiltZero = +$("tiltZero").value || 0;
  tracker.reset();

  function readHomeInputs() {
    home.lat = +$("homeLat").value; home.lon = +$("homeLon").value; home.alt = +$("homeAlt").value;
    rebuildHomeGraphics(); save();
  }
  ["homeLat", "homeLon", "homeAlt"].forEach((id) => $(id).addEventListener("change", () => { readHomeInputs(); map.panTo(ll(home)); }));
  home.lat = +$("homeLat").value; home.lon = +$("homeLon").value; home.alt = +$("homeAlt").value;
  $("btnHomeCenter").addEventListener("click", () => {
    const c = map.getCenter();
    $("homeLat").value = c.lat.toFixed(6); $("homeLon").value = c.lng.toFixed(6);
    readHomeInputs();
  });
  $("btnPlaneHome").addEventListener("click", () => { $("mode").value = "manual"; placePlane(45, 300); });
  $("mode").addEventListener("change", () => { onModeChange(); save(); });

  function onModeChange() {
    const m = $("mode").value;
    if (m === "orbit") flight.orbitAng = M.geometry(home, plane.lat, plane.lon, 0).bearing;
    if (m !== "goto") { flight.target = null; map.removeLayer(targetDot); }
  }

  // ------------------------------------------------------------------ map interaction
  homeMarker.on("drag", (e) => {
    const p = e.target.getLatLng();
    $("homeLat").value = p.lat.toFixed(6); $("homeLon").value = p.lng.toFixed(6);
    home.lat = p.lat; home.lon = p.lng;
    rebuildHomeGraphics();
  });
  homeMarker.on("dragend", save);
  planeMarker.on("dragstart", () => {
    draggingPlane = true;
    if ($("mode").value !== "manual") { $("mode").value = "manual"; onModeChange(); save(); }
  });
  planeMarker.on("drag", (e) => { const p = e.target.getLatLng(); setPlaneLatLon(p.lat, p.lng, true); });
  planeMarker.on("dragend", () => { draggingPlane = false; });
  map.on("click", (e) => {
    if ($("mode").value !== "goto") return;
    flight.target = { lat: e.latlng.lat, lon: e.latlng.lng };
    targetDot.setLatLng(e.latlng).addTo(map);
  });
  planeMarker.getElement().addEventListener("wheel", (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    setAlt(plane.up + (ev.deltaY < 0 ? 1 : -1) * (ev.shiftKey ? 50 : 10));
    save();
  }, { passive: false });
  document.addEventListener("keydown", (ev) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement && document.activeElement.tagName)) return;
    if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return;
    ev.preventDefault();
    setAlt(plane.up + (ev.key === "ArrowUp" ? 1 : -1) * (ev.shiftKey ? 50 : 10));
  });

  // ------------------------------------------------------------------ link (serial)
  const enc = new TextEncoder();
  let bridgeAvailable = false;

  function setLinkUI() {
    const m = $("linkMode").value;
    $("portRow").hidden = m !== "bridge";
    $("btnConnect").disabled = m === "preview";
    $("btnConnect").textContent = link.connected && m !== "preview" ? "Disconnect" : "Connect";
    if (m === "preview") chip($("linkStatus"), "preview - no hardware", "good");
    else if (link.connected) chip($("linkStatus"), performance.now() < link.readyAt ? "connected - Nano resetting..." : "connected", "good");
    else chip($("linkStatus"), "not connected", "warn");
    $("linkHint").textContent =
      m === "preview" ? "Runs the virtual tracker only. Use this to try the map without hardware." :
      m === "webserial" ? ("serial" in navigator ? "Choose the Nano's USB port. The Nano resets when the port opens, so wait about 3 s before starting." : "This browser has no Web Serial. Use Chrome or Edge, or the Python bridge.") :
      (bridgeAvailable ? "Bridge found. Pick the port and connect." : "No bridge found. Start it with: python3 server.py, then open the page it prints.");
  }
  async function closeLink() {
    flight.running = false;
    if (link.close) { try { await link.close(); } catch (e) { /* ignore */ } }
    link.send = link.close = null;
    link.connected = $("linkMode").value === "preview";
    setLinkUI(); lockHome();
  }
  async function connectWebSerial() {
    if (!("serial" in navigator)) return setLinkUI();
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: +$("baud").value || 57600 });
    const writer = port.writable.getWriter();
    link.send = (s) => writer.write(enc.encode(s)).catch(linkFailed);
    link.close = async () => { try { writer.releaseLock(); } catch (e) { /* */ } await port.close(); };
    link.connected = true; link.readyAt = performance.now() + 2800;
  }
  async function listBridgePorts() {
    try {
      const r = await fetch("/api/ports");
      const j = await r.json();
      bridgeAvailable = true;
      $("portSel").innerHTML = j.ports.map((p) => '<option value="' + p.device + '">' + p.device + " - " + (p.description || "") + "</option>").join("") || "<option value=''>no ports found</option>";
    } catch (e) { bridgeAvailable = false; }
    setLinkUI();
  }
  async function connectBridge() {
    const r = await fetch("/api/connect", { method: "POST", body: JSON.stringify({ port: $("portSel").value, baud: +$("baud").value || 57600 }) });
    if (!r.ok) throw new Error(await r.text());
    let buf = "", busy = false;
    const flush = async () => {
      if (busy || !buf) return;
      busy = true;
      const body = buf; buf = "";
      try { await fetch("/api/send", { method: "POST", body }); } catch (e) { linkFailed(e); }
      busy = false; if (buf) flush();
    };
    link.send = (s) => { buf += s; flush(); };
    link.close = () => fetch("/api/disconnect", { method: "POST", body: "" });
    link.connected = true; link.readyAt = performance.now() + 2800;
  }
  function linkFailed(err) {
    log("! link error: " + (err && err.message ? err.message : err));
    closeLink();
  }
  $("btnConnect").addEventListener("click", async () => {
    try {
      if (link.connected && $("linkMode").value !== "preview") await closeLink();
      else if ($("linkMode").value === "webserial") await connectWebSerial();
      else if ($("linkMode").value === "bridge") await connectBridge();
    } catch (e) { log("! " + (e && e.message ? e.message : e)); link.connected = false; }
    setLinkUI(); lockHome();
  });
  $("linkMode").addEventListener("change", async () => {
    await closeLink();
    if ($("linkMode").value === "bridge") await listBridgePorts();
    setLinkUI(); save();
  });
  $("baud").addEventListener("change", save);

  // ------------------------------------------------------------------ sending
  function currentPhase(el) {
    if (!flight.running) return "idle";
    if ($("skipHome").checked) return "flight";
    if (el < 3) return "nofix";
    if (el < 6) return "weak";
    if (el < 11) return "home";
    return "flight";
  }
  function corrupt(line) {
    const cut = 1 + Math.floor(Math.random() * (line.length - 3));
    const opts = [line.slice(0, cut) + "\n", line.slice(0, cut) + "#@!" + line.slice(cut), ",,,\n", "abc\n"];
    return opts[Math.floor(Math.random() * opts.length)];
  }
  function emit() {
    if (!flight.running) return;
    const el = (performance.now() - flight.t0) / 1000;
    const ph = currentPhase(el);
    flight.phase = ph;
    let sats, lat, lon, alt;
    if (ph === "nofix") { sats = Math.floor(el) % 4; lat = 0; lon = 0; alt = 0; }
    else if (ph === "weak") { sats = 4 + (Math.floor(el) % 2); lat = home.lat; lon = home.lon; alt = home.alt; }
    else if (ph === "home") { sats = 9; lat = home.lat; lon = home.lon; alt = home.alt; }
    else if ($("gpsLost").checked) { sats = 0; lat = 0; lon = 0; alt = 0; }
    else { sats = +$("sats").value; lat = plane.lat; lon = plane.lon; alt = home.alt + plane.up; }
    const n = +$("noise").value;
    if (n > 0 && lat !== 0) {
      lat += (gauss() * n) / M.M_PER_DEG;
      lon += (gauss() * n) / (M.M_PER_DEG * Math.cos(M.rad(home.lat)));
    }
    let line = sats + "," + lat.toFixed(6) + "," + lon.toFixed(6) + "," + alt.toFixed(1) + "\n";
    if (Math.random() < +$("glitch").value) line = corrupt(line);
    if (link.send) link.send(line);
    const res = tracker.receive(line);
    txCount++;
    $("txCount").textContent = txCount;
    log(line.trim() + "   > " + res);
    lockHome();
  }
  function startEmitTimer() {
    if (emitTimer) clearInterval(emitTimer);
    emitTimer = setInterval(emit, 1000 / Math.max(1, +$("rate").value));
  }
  $("btnStart").addEventListener("click", () => {
    if (flight.running) { flight.running = false; flight.phase = "idle"; lockHome(); return; }
    tracker.reset();
    if ($("skipHome").checked) tracker.setHome(home.lat, home.lon, home.alt);
    flight.running = true; flight.t0 = performance.now();
    log("--- start ---");
    lockHome();
  });

  // ------------------------------------------------------------------ physics + display
  function movePlane(dt) {
    const mode = $("mode").value, v = +$("speed").value;
    if (mode === "orbit") {
      const R = +$("radius").value;
      flight.orbitAng = M.wrap360(flight.orbitAng + M.deg((v / R) * dt));
      const p = M.destination(home, flight.orbitAng, R);
      plane.heading = M.wrap360(flight.orbitAng + 90);
      setPlaneLatLon(p.lat, p.lon, false);
    } else if (mode === "goto" && flight.target) {
      const g = M.geometry(plane, flight.target.lat, flight.target.lon, 0);
      if (g.dist > v * dt) {
        const p = M.destination(plane, g.bearing, v * dt);
        plane.heading = g.bearing;
        setPlaneLatLon(p.lat, p.lon, false);
      } else {
        setPlaneLatLon(flight.target.lat, flight.target.lon, false);
        flight.target = null; map.removeLayer(targetDot);
      }
    }
  }

  function gauge(svg, title, val, tgt) {
    const cx = 80, cy = 92, r = 56;
    const P = (v, rr) => { const a = Math.PI * (1 - v / 180); return [cx + rr * Math.cos(a), cy - rr * Math.sin(a)].map((x) => x.toFixed(1)); };
    let s = '<path d="M' + P(0, r).join(",") + " A" + r + " " + r + " 0 0 1 " + P(180, r).join(",") + '" fill="none" stroke="var(--line)" stroke-width="7"/>';
    [0, 45, 90, 135, 180].forEach((v) => {
      const a = P(v, r - 9), b = P(v, r + 1), t = P(v, r + 12);
      s += '<line x1="' + a[0] + '" y1="' + a[1] + '" x2="' + b[0] + '" y2="' + b[1] + '" stroke="var(--muted)" stroke-width="1"/>' +
           '<text x="' + t[0] + '" y="' + (+t[1] + 3) + '" font-size="9" text-anchor="middle" style="fill:var(--muted)">' + v + "</text>";
    });
    const T = P(tgt, r - 3), A = P(val, r - 6);
    s += '<line x1="' + cx + '" y1="' + cy + '" x2="' + T[0] + '" y2="' + T[1] + '" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="3 3"/>' +
         '<line x1="' + cx + '" y1="' + cy + '" x2="' + A[0] + '" y2="' + A[1] + '" stroke="var(--accent)" stroke-width="3" stroke-linecap="round"/>' +
         '<circle cx="' + cx + '" cy="' + cy + '" r="4" style="fill:var(--accent)"/>' +
         '<text x="' + cx + '" y="11" font-size="11" font-weight="600" text-anchor="middle" style="fill:var(--text)">' + title + "</text>" +
         '<text x="' + cx + '" y="114" font-size="10" text-anchor="middle" style="fill:var(--text)">' + val.toFixed(0) + "° → " + tgt.toFixed(0) + "°</text>";
    svg.innerHTML = s;
  }

  function refresh() {
    const g = M.geometry(home, plane.lat, plane.lon, plane.up);
    const rel = M.wrap180(g.bearing - cfg.panCenter);
    const rear = Math.abs(rel) > 90;
    $("rDist").textContent = g.dist.toFixed(0) + " m";
    $("rBrg").textContent = g.bearing.toFixed(0) + "°";
    $("rElev").textContent = g.elev.toFixed(1) + "°";
    $("rAlt").textContent = plane.up.toFixed(0) + " m";
    $("rZone").textContent = (rear ? "rear, flip " : "front ") + (rel >= 0 ? "+" : "") + rel.toFixed(0) + "°";

    // plane graphics
    const svg = $("planeSvg");
    if (svg) svg.style.transform = "rotate(" + plane.heading.toFixed(0) + "deg)";
    if (tick % 4 === 0) planeMarker.setTooltipContent(plane.up.toFixed(0) + " m  |  " + g.dist.toFixed(0) + " m away");
    lineTarget.setLatLngs([ll(home), ll(plane)]);

    // tracker beam
    if (tracker.homeSet) {
      const pt = M.pointing(cfg, tracker.pan, tracker.tilt);
      const err = M.angleBetween(pt.az, pt.elev, g.bearing, g.elev);
      const len = Math.max(400, g.dist * 1.1);
      const col = err < 6 ? "#1a9a4a" : err < 20 ? "#d98a00" : "#d4351c";
      const a = M.destination(home, pt.az - 6, len), b = M.destination(home, pt.az + 6, len), c = M.destination(home, pt.az, len);
      beamCone.setLatLngs([ll(home), ll(a), ll(b)]).setStyle({ color: col, fillColor: col });
      beamLine.setLatLngs([ll(home), ll(c)]).setStyle({ color: col });
      chip($("rErr"), err.toFixed(1) + "°", err < 6 ? "good" : err < 20 ? "warn" : "bad");
      gauge($("gPan"), "PAN servo", tracker.pan, tracker.panTarget);
      gauge($("gTilt"), "TILT servo" + (pt.flipped ? " (flipped)" : ""), tracker.tilt, tracker.tiltTarget);
    } else {
      beamCone.setLatLngs([]); beamLine.setLatLngs([]);
      $("rErr").textContent = "-"; $("rErr").className = "";
      gauge($("gPan"), "PAN servo", tracker.pan, tracker.panTarget);
      gauge($("gTilt"), "TILT servo", tracker.tilt, tracker.tiltTarget);
    }
    $("rStatus").textContent = tracker.status;

    // chips
    const ready = performance.now() >= link.readyAt;
    $("btnStart").disabled = !link.connected || (!ready && !flight.running);
    $("btnStart").textContent = flight.running ? "Stop sending" : "Start sending";
    $("btnStart").className = flight.running ? "stop" : "primary";
    const names = { idle: "idle", nofix: "sending: no fix", weak: "sending: weak fix", home: "sending: good fix at home", flight: "sending: flight" };
    chip($("phaseChip"), names[flight.running ? flight.phase : "idle"], flight.running ? "good" : "");
    chip($("homeChip"), tracker.homeSet ? "home: SET (LED on)" : "home: not set", tracker.homeSet ? "good" : "warn");
    if (link.mode !== $("linkMode").value || tick % 20 === 0) { link.mode = $("linkMode").value; setLinkUI(); }
  }

  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now; tick++;
    movePlane(dt);
    tracker.step(dt);
    refresh();
  }, 50);

  // ------------------------------------------------------------------ init
  link.connected = $("linkMode").value === "preview";
  setAlt(+$("alt").value);
  rebuildHomeGraphics();
  placePlane(45, 300);
  onModeChange();
  startEmitTimer();
  lockHome();
  setLinkUI();
  if ($("linkMode").value === "bridge") listBridgePorts();
  else if (location.protocol.startsWith("http")) fetch("/api/ports").then((r) => { bridgeAvailable = r.ok; }).catch(() => {});
  map.setView(ll(home), 15);
})();
