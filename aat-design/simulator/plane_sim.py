#!/usr/bin/env python3
"""
Plane simulator for the antenna tracker.

Sends "SATS,LAT,LON,ALT\\n" lines over a serial port, exactly like the plane's telemetry.
Needs pyserial for real ports:  pip install pyserial   (not needed with --dry-run)

Quick start (Nano connected over USB - its USB serial IS the hardware Serial D0/D1):
    python3 plane_sim.py --list-ports
    python3 plane_sim.py --port /dev/cu.usbserial-XXXX --scenario steps
    python3 plane_sim.py --dry-run --scenario arc --duration 30       # no hardware

Flight timeline (so the tracker's home logic is tested too):
    1. no fix       : sats 0-3, lat/lon 0,0            -> must be ignored
    2. weak fix     : sats 4-5 at home                 -> must NOT set home (needs > 5)
    3. good fix     : sats 9 at home (several seconds) -> tracker averages 10 frames = HOME
    4. scenario     : the chosen flight

Scenarios:
    steps    (--step N holds one position) hold fixed directions for a few seconds each (servo calibration / direction check),
             including behind the tracker (135, 180, -135 deg) to test flip mode
    arc      sweep left-right across the pan range while climbing and descending (normal flight)
    orbit    full 360 deg circle (past +-90 deg from centre the tracker flips: pan to the opposite side, tilt past vertical)
    outback  fly straight out and climb, then come back and overfly home (min-distance logic)
    flyover  straight pass directly over home (elevation -> ~90, bearing flips)
    dropout  arc, but GPS periodically loses fix (tracker must hold position)

The expected servo angles are printed next to every second of data, using the same maths
as the sketch, so you can compare them with what the servos really do. Keep
--pan-center / --pan-reverse / --tilt-reverse / --tilt-zero / --no-flip equal to the sketch settings.
"""
import argparse
import math
import random
import sys
import time

M_PER_DEG = 111320.0


# ------------------------------------------------------------------ scenarios
# Each scenario returns (north_m, east_m, up_m, sats) at flight time t (seconds).
def sc_steps(a, t):
    # (relative bearing from pan centre in deg, elevation deg)
    seq = [(-90, 0), (-45, 0), (0, 0), (45, 0), (90, 0),
           (135, 0), (180, 0), (-135, 0), (180, 45), (0, 0),
           (0, 15), (0, 30), (0, 45), (0, 60), (0, 75), (0, 85), (0, 0)]
    hold = a.hold
    i = (a.step - 1) % len(seq) if a.step else int(t // hold) % len(seq)
    rel, elev = seq[i]
    return polar(a.pan_center + rel, a.radius, a.radius * math.tan(math.radians(elev)), 9)


def sc_arc(a, t):
    brg = a.pan_center + 80 * math.sin(2 * math.pi * t / 60.0)
    up = 70 + 50 * math.sin(2 * math.pi * t / 40.0)
    return polar(brg, a.radius, up, 9)


def sc_orbit(a, t):
    brg = 360.0 * t / 60.0
    return polar(brg, a.radius, 100.0, 9)


def sc_outback(a, t):
    period = 80.0
    ph = (t % period) / period
    tri = 1 - abs(2 * ph - 1)            # 0 -> 1 -> 0
    return polar(a.pan_center, a.radius * tri, 120 * tri, 9)


def sc_flyover(a, t):
    period = 40.0
    ph = (t % period) / period
    d = (ph * 2 - 1) * a.radius * 1.5    # -1.5R .. +1.5R along the line
    axis = math.radians(a.pan_center + 90)   # fly perpendicular to the pan centre
    return d * math.cos(axis), d * math.sin(axis), 100.0, 9


def sc_dropout(a, t):
    n, e, u, _ = sc_arc(a, t)
    ph = t % 20.0
    if 12 <= ph < 15:
        return n, e, u, 4            # weak fix, position still sent: must be ignored
    if 15 <= ph < 18:
        return None                  # total loss: 0 sats, 0,0 position
    return n, e, u, 9


def polar(bearing_deg, dist, up, sats):
    b = math.radians(bearing_deg)
    return dist * math.cos(b), dist * math.sin(b), up, sats


SCENARIOS = {"steps": sc_steps, "arc": sc_arc, "orbit": sc_orbit,
             "outback": sc_outback, "flyover": sc_flyover, "dropout": sc_dropout}


# ------------------------------------------------------------------ helpers
def wrap180(x):
    while x > 180:
        x -= 360
    while x < -180:
        x += 360
    return x


class Tracker:
    """Mirror of the sketch's aimAt(): predicts the servo angles, including flip mode."""
    HYST = 5.0
    MIN_DIST = 5.0

    def __init__(self, a):
        self.a = a
        self.flipped = False
        self.pan = 90.0
        self.tilt = a.tilt_zero

    def update(self, n, e, up):
        a = self.a
        dist = math.hypot(n, e)
        brg = math.degrees(math.atan2(e, n)) % 360
        elev = max(0.0, min(90.0, math.degrees(math.atan2(up, dist))))
        if dist >= self.MIN_DIST:
            rel_n = wrap180(brg - a.pan_center)
            rel_f = wrap180(rel_n + 180)
            if not a.no_flip:
                if not self.flipped and abs(rel_n) > 90 + self.HYST:
                    self.flipped = True
                elif self.flipped and abs(rel_f) > 90 + self.HYST:
                    self.flipped = False
            else:
                self.flipped = False
            rel = max(-90.0, min(90.0, rel_f if self.flipped else rel_n))
            self.pan = 90 + (-rel if a.pan_reverse else rel)
        ang = 180 - elev if self.flipped else elev
        tilt = a.tilt_zero - ang if a.tilt_reverse else a.tilt_zero + ang
        self.tilt = max(0.0, min(180.0, tilt))
        return dist, brg, elev, self.pan, self.tilt, self.flipped


def to_latlon(a, n, e):
    lat = a.lat + n / M_PER_DEG
    lon = a.lon + e / (M_PER_DEG * math.cos(math.radians(a.lat)))
    return lat, lon


def list_ports():
    try:
        from serial.tools import list_ports as lp
    except ImportError:
        sys.exit("pyserial missing: pip install pyserial")
    ports = list(lp.comports())
    if not ports:
        print("no serial ports found")
    for p in ports:
        print("%-28s %s" % (p.device, p.description))


# ------------------------------------------------------------------ main
def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--port", help="serial port, e.g. /dev/cu.usbserial-1410 or COM5")
    p.add_argument("--baud", type=int, default=57600, help="must match SERIAL_BAUD in the sketch")
    p.add_argument("--scenario", choices=sorted(SCENARIOS), default="steps")
    p.add_argument("--dry-run", action="store_true", help="print lines to the screen, no serial port")
    p.add_argument("--list-ports", action="store_true")
    p.add_argument("--rate", type=float, default=5.0, help="updates per second (default 5)")
    p.add_argument("--duration", type=float, default=0, help="stop after N seconds of flight (0 = forever)")
    p.add_argument("--lat", type=float, default=45.000000, help="home latitude")
    p.add_argument("--lon", type=float, default=19.000000, help="home longitude")
    p.add_argument("--home-alt", type=float, default=120.0, help="altitude (m) sent at home, e.g. MSL")
    p.add_argument("--radius", type=float, default=300.0, help="flight radius in metres")
    p.add_argument("--hold", type=float, default=6.0, help="seconds per position in the 'steps' scenario")
    p.add_argument("--step", type=int, default=0,
                   help="'steps' scenario: hold this step number (1-based) forever, for calibration")
    p.add_argument("--noise", type=float, default=0.5, help="GPS jitter in metres (std dev)")
    p.add_argument("--glitch", type=float, default=0.0,
                   help="probability (0-1) of sending a corrupted line, e.g. 0.05")
    p.add_argument("--skip-home", action="store_true", help="skip the no-fix/weak-fix/home phases (only if the tracker already has its home set, otherwise the first flight position becomes home)")
    # keep these equal to the sketch
    p.add_argument("--pan-center", type=float, default=0.0, help="PAN_CENTER_BEARING in the sketch")
    p.add_argument("--pan-reverse", action="store_true")
    p.add_argument("--tilt-reverse", action="store_true")
    p.add_argument("--tilt-zero", type=float, default=0.0)
    p.add_argument("--no-flip", action="store_true", help="match FULL_CIRCLE=false in the sketch")
    a = p.parse_args()

    if a.list_ports:
        list_ports()
        return

    ser = None
    if not a.dry_run:
        if not a.port:
            sys.exit("give --port (see --list-ports) or use --dry-run")
        try:
            import serial
        except ImportError:
            sys.exit("pyserial missing: pip install pyserial")
        ser = serial.Serial(a.port, a.baud, timeout=0)
        time.sleep(2.0)               # Nano resets when the port opens: wait for the bootloader
        print("opened %s @ %d baud" % (a.port, a.baud))

    scen = SCENARIOS[a.scenario]
    trk = Tracker(a)
    last = None
    dt = 1.0 / a.rate
    t0 = time.monotonic()
    last_report = -1
    # phase lengths in seconds
    T_NOFIX, T_WEAK, T_HOME = (0, 0, 0) if a.skip_home else (3.0, 3.0, 5.0)
    T_FLIGHT0 = T_NOFIX + T_WEAK + T_HOME
    print("scenario=%s  home=%.6f,%.6f  pan-center=%.0f  (Ctrl+C to stop)" %
          (a.scenario, a.lat, a.lon, a.pan_center))

    try:
        k = 0
        while True:
            now = time.monotonic() - t0
            if a.duration and now - T_FLIGHT0 > a.duration:
                break
            note = ""
            n = e = up = 0.0
            if now < T_NOFIX:
                sats, lat, lon, alt = int(now), 0.0, 0.0, 0.0
                note = "phase 1: no fix (ignored)"
            elif now < T_NOFIX + T_WEAK:
                sats = 4 + int(now % 2)
                lat, lon, alt = a.lat, a.lon, a.home_alt
                note = "phase 2: weak fix, sats<=5 (must not set home)"
            elif now < T_FLIGHT0:
                sats = 9
                lat, lon, alt = a.lat, a.lon, a.home_alt
                note = "phase 3: good fix at home (tracker sets HOME, LED on)"
            else:
                r = scen(a, now - T_FLIGHT0)
                if r is None:
                    sats, lat, lon, alt = 0, 0.0, 0.0, 0.0
                    note = "GPS lost"
                else:
                    n, e, up, sats = r
                    lat, lon = to_latlon(a, n, e)
                    alt = a.home_alt + up
                    if sats <= 5:
                        note = "weak fix (ignored)"
            if sats > 5 or now < T_FLIGHT0:
                lat += random.gauss(0, a.noise) / M_PER_DEG if lat else 0
                lon += random.gauss(0, a.noise) / (M_PER_DEG * math.cos(math.radians(a.lat))) if lon else 0

            if now >= T_FLIGHT0 and sats > 5:
                last = trk.update(n, e, up)          # every frame, like the sketch

            line = "%d,%.6f,%.6f,%.1f\n" % (sats, lat, lon, alt)
            if a.glitch and random.random() < a.glitch:
                cut = random.randint(1, len(line) - 2)
                line = random.choice([line[:cut] + "\n", line[:cut] + "#@!" + line[cut:], ",,,\n", "abc\n"])
            if ser:
                ser.write(line.encode("ascii", "replace"))

            if int(now) != last_report:
                last_report = int(now)
                if now >= T_FLIGHT0 and sats > 5:
                    d, brg, el, pan, tilt, fl = last
                    print("t=%5.1fs sats=%d dist=%4.0fm brg=%5.1f elev=%4.1f | expect PAN=%5.1f TILT=%5.1f %s %s"
                          % (now - T_FLIGHT0, sats, d, brg, el, pan, tilt, "FLIP" if fl else "    ", note))
                else:
                    print("t=%5.1fs sats=%d  %s" % (now, sats, note))
                if a.dry_run:
                    print("        >", line.strip())

            k += 1
            nxt = t0 + k * dt
            time.sleep(max(0.0, nxt - time.monotonic()))
    except KeyboardInterrupt:
        pass
    finally:
        if ser:
            ser.close()
        print("\nstopped")


if __name__ == "__main__":
    main()
