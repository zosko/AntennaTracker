# Pan/Tilt Antenna Tracker (2 servos)

Parametric FreeCAD model, 3D-printable (PLA/PETG). Built for two 9g servos (SG90) and scalable to MG996R by changing one line.

## Build / regenerate
```
/Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd antenna_tracker.py
```
- Edit `SERVO = "9g"` to `"MG996R"` at the top of `antenna_tracker.py`, or run with `AAT_SERVO=MG996R`.
- Writes `AAT.FCStd` (assembled model, with servo dummies) and `stl/<servo>/{base,turntable,antenna_arm}.stl`.
- Runs self-checks: valid solids, servo fit, pan +-90 and tilt 0-90 sweep collisions, Prusa bed fit, watertight STLs.

## Parts
| part | notes |
|---|---|
| `base` | pan servo drops into the pocket, tabs screw into the rim. Flange has 4 mounting holes. Cable slot at the rear. |
| `turntable` | plate screwed onto the pan horn. Wall A holds the tilt servo and wall B is the pivot wall. |
| `antenna_arm` | C-frame on the tilt horn, with an antenna plate (centre 6.5 mm hole + 4 small holes). Prints with the antenna plate face down. |

## BOM
| | 9g | MG996R |
|---|---|---|
| servos | 2x SG90-class | 2x MG996R |
| servo tab screws (4) | M2 x 8 self-tapping | M4 x 12 self-tapping |
| horn screws (4 + 4) | M2 x 6 self-tapping (horn bolt-circle holes) | M2.5/M3 x 8 self-tapping |
| pivot bolt + nut | M3 x 10 + nyloc nut | M5 x 16 + nyloc nut |
| base mounting | 4x M4 | 4x M5 |

Pivot assembly: the bolt head sits inside the arm frame, goes through the arm's ear, and is clamped by a nut on the wall-B side of the ear. The shank turns freely in the wall-B hole.

## Print settings
0.2 mm layers, 3-4 walls, 25% infill, no supports. Print orientation is already baked into the STLs.

## Limits and notes
- A 9g servo gives about 180 deg. Pan covers +-90 deg and tilt covers 0-90 deg (0 = horizontal).
- Payload is about 150 g or less for 9g. The MG996R build handles several times more.
- **Servo dimensions in the table are nominal.** Measure yours with calipers and adjust `SERVOS` (especially `tab_z`, `shaft_off`, `horn_top` and the horn bolt pattern) before printing.
- Set the servo to centre (90 deg) before fitting the horns. Pan centre should face the middle of your tracking range.

## Arduino controller (Nano)
Sketch: `antenna_tracker/antenna_tracker.ino` (needs only the built-in `Servo` library).

### Wiring
![Wiring diagram](wiring.svg)

| From | To |
|---|---|
| Pan servo signal | Nano D9 |
| Tilt servo signal | Nano D10 |
| Servo power (red) | 5 V (9g: Nano 5 V pin is OK; MG996R: external 5-6 V supply) |
| Servo ground (brown/black) | GND, shared with the Nano and any external supply |
| Telemetry TX (plane/receiver) | Nano RX (D0) |
| Telemetry GND | Nano GND |

- With an external servo supply, join its ground to the Nano GND. Do not connect its +V to the Nano 5 V pin.
- Add a 470-1000 uF capacitor across the servo power rails to prevent brown-outs.
- Telemetry must be 5 V TTL. Use a level shifter or divider for 3.3 V sources if the link is bidirectional.
- Serial carries the plane data, so there is no debug output.
- Disconnect the telemetry wire from D0 while uploading the sketch.

### Data format
One line per update at 57600 baud (change `SERIAL_BAUD` in the sketch to match your link):
```
SATS,LAT,LON,ALT
9,45.123456,19.123456,152.4
```
LAT and LON are signed decimal degrees, and ALT is in metres.

### Setup
1. Mount the tracker level. Face the pan centre toward the middle of your flight area and set `PAN_CENTER_BEARING` to that compass bearing (0 = north, 90 = east).
2. Upload the sketch. Both servos centre on power-up, so fit the horns at pan 90 deg and tilt horizontal.
3. If an axis moves the wrong way, flip `PAN_REVERSE` or `TILT_REVERSE`. If tilt 0 deg is not horizontal, adjust `TILT_ZERO_ANGLE`.
4. Power the tracker at the launch point. Home is set from the average of the first 10 frames with `SATS > 5`, and the LED on D13 turns on.
5. Frames with 5 or fewer satellites are ignored, and the tracker holds its last position.

### Bench test (no plane)
Open the Serial monitor at the sketch's baud rate (line ending: Newline).
- Send `8,45.0,19.0,100` ten times to set home. The LED turns on.
- Send `8,45.001,19.0,150`. The tracker points north and up.
- Send `8,45.001,19.001,100`. The tracker pans about 35 deg east of north (pan servo near 125 deg) and stays horizontal.
- Pure east (`8,45.0,19.001,100`) sits exactly on the ±90 deg pan limit with the default `PAN_CENTER_BEARING = 0`. The pan servo goes to its end stop at 180 deg. Anything west of that line is clamped to the same edge.

### Limits
- Pan covers ±90 deg around `PAN_CENTER_BEARING`, and targets behind that range are clamped.
- Tilt covers 0-90 deg, and targets below the horizon are clamped to horizontal.
- Within 5 m of home the pan holds.
- Altitude is measured relative to home, so the plane's ALT must use the same reference for the whole flight.

## Plane simulator (test before the field)
`simulator/plane_sim.py` sends fake `SATS,LAT,LON,ALT` lines over serial, the same way the plane's telemetry does. It needs Python 3 and `pip install pyserial` (not needed for `--dry-run`).

### Fastest test: Nano over USB
The Nano's USB port is wired to the same hardware Serial (D0/D1) the sketch listens on, so no telemetry wiring is needed.
```
python3 simulator/plane_sim.py --list-ports
python3 simulator/plane_sim.py --port /dev/cu.usbserial-XXXX --scenario steps
```
- Use the same baud as `SERIAL_BAUD` in the sketch (default 57600, `--baud` to change).
- Close the Arduino Serial monitor first, because only one program can hold the port.
- Opening the port resets the Nano, so the simulator waits 2 s for the bootloader.
- `--dry-run` prints the lines without a port.

### What every run does
1. **No fix:** sats 0-3 at `0,0`. The tracker must ignore these.
2. **Weak fix:** sats 4-5 at home. This must not set home, because it needs `SATS > 5`.
3. **Good fix:** sats 9 at home for about 5 s. The tracker averages 10 frames to set home, and the LED on D13 turns on.
4. **Scenario:** the chosen flight starts.

The log prints the **expected PAN and TILT servo angles** every second, using the same maths as the sketch. Compare them with the servos.

### Scenarios (`--scenario`)
| name | what it tests |
|---|---|
| `steps` | holds fixed directions for 6 s each: -90, -45, 0, +45, +90 deg pan, then tilt 15 to 85 deg. Use it first to check servo direction, centre and end stops. |
| `arc` | sweeps left and right across the pan range while climbing and descending (normal flight). |
| `orbit` | full 360 deg circle. Bearings outside the pan range should clamp at the end stop. |
| `outback` | flies out and climbs, then returns and overflies home (tests the 5 m pan hold). |
| `flyover` | straight pass directly over home, with elevation near 90 deg and the bearing flipping. |
| `dropout` | `arc`, but with weak fix and total GPS loss every 20 s. The tracker must hold its last position. |

### Useful options
| option | meaning |
|---|---|
| `--pan-center 90` | match `PAN_CENTER_BEARING`. Also match `--pan-reverse`, `--tilt-reverse` and `--tilt-zero` to the sketch so the expected angles are right. |
| `--lat/--lon/--home-alt` | home position (default 45.0, 19.0, 120 m). Altitude is sent as `home-alt + height`, so it also tests the relative-altitude logic. |
| `--radius 300` | flight radius in metres. |
| `--noise 0.5` | GPS jitter in metres. |
| `--glitch 0.05` | corrupts about 5% of lines. The tracker must not jump. |
| `--rate 5` | updates per second. |
| `--duration 60` | stop after 60 s of flight. |
| `--skip-home` | skips phases 1-3. Use it only when the tracker already has its home. |

Example full test, with the tracker facing east and noisy, glitchy data:
```
python3 simulator/plane_sim.py --port /dev/cu.usbserial-XXXX --scenario arc \
  --pan-center 90 --noise 1.0 --glitch 0.05
```
To retest home, reset the Nano. Home is only set once per power-up.
