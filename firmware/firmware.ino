/*
  Pan/Tilt Antenna Tracker - Arduino Nano (ATmega328P)

  Input  : hardware Serial (RX = D0, TX = D1), one text line per update:
               SATS,LAT,LON,ALT\n
           e.g. 9,45.123456,19.123456,152.4
           SATS = satellites (integer)
           LAT, LON = decimal degrees, signed (S and W negative)
           ALT = metres (same reference all flight, e.g. MSL or relative)
  Servos : PAN on D9, TILT on D10

  HOME  : the first frames with SATS > 5 are averaged and become the tracker position
          (and the altitude reference). Place the tracker at the launch/home point and
          power the plane's telemetry up there. LED (D13) turns on when home is set.

  Geometry (matches the CAD model):
    PAN  : servo is ~180 deg. 90 deg = tracker facing PAN_CENTER_BEARING. Covers +-90 deg.
    TILT : servo angle 0 = antenna horizontal (front), 90 = straight up,
           180 = horizontal pointing backwards (arm swings over the top).

  FULL CIRCLE ("flip" mode): for a plane behind the tracker (more than 90 deg from
    PAN_CENTER_BEARING) the pan servo turns to the OPPOSITE bearing and the tilt goes
    past vertical (tilt = 180 - elevation). The antenna then points backwards at the plane.
    Set FULL_CIRCLE = false to go back to +-90 deg pan / 0-90 deg tilt only.

  NOTE: Serial is used for plane data, so there is no debug output.
        Disconnect the telemetry RX wire from D0 while uploading the sketch.
*/
#include <Servo.h>

// ------------------------------ USER SETTINGS ---------------------------------------
const long SERIAL_BAUD = 57600;   // must match the plane's telemetry baud rate
const uint8_t MIN_SATS = 6;       // SATS > 5  -> valid fix / home allowed
const uint8_t HOME_SAMPLES = 10;  // valid frames averaged to set home

const float PAN_CENTER_BEARING = 0.0;  // compass bearing (deg, 0 = N, 90 = E) the
                                       // tracker faces when the pan servo is at 90 deg.
                                       // Point the tracker at the middle of your flight area.
const bool PAN_REVERSE = true;         // flip if the antenna turns the wrong way
const bool TILT_REVERSE = false;       // flip if tilt goes down instead of up
const float TILT_ZERO_ANGLE = 0.0;     // tilt servo angle when antenna is horizontal
const bool FULL_CIRCLE = true;         // flip mode: 360 deg coverage (needs tilt 0-180 deg)
const float FLIP_HYST = 5.0;           // deg past the +-90 limit before flipping (no chatter)

const int PAN_PIN = 9;
const int TILT_PIN = 10;
const int SERVO_MIN_US = 500;  // 9g: ~500-2400 us. MG996R: ~500-2500 us
const int SERVO_MAX_US = 2400;

const float MIN_DISTANCE_M = 5.0;  // closer than this: hold pan (bearing is noise)
const float MAX_SLEW_DPS = 90.0;   // max servo speed, deg per second
const unsigned long LOOP_MS = 20;  // servo update period
// -------------------------------------------------------------------------------------

const float M_PER_DEG = 111320.0;  // metres per degree of latitude

Servo panServo, tiltServo;

bool homeSet = false;
uint8_t homeCount = 0;
int64_t sumLat = 0, sumLon = 0;
float sumAlt = 0;
int32_t homeLatE7 = 0, homeLonE7 = 0;
float homeAlt = 0, cosHomeLat = 1;

bool flipped = false;                                // true = antenna pointing backwards
float panNow = 90, tiltNow = TILT_ZERO_ANGLE;        // current servo angles
float panTarget = 90, tiltTarget = TILT_ZERO_ANGLE;  // wanted servo angles

char lineBuf[64];
uint8_t lineLen = 0;
unsigned long lastLoop = 0;

// ---- helpers -------------------------------------------------------------------------
// Parse "[-]ddd.dddddd" into degrees * 1e7 (integer keeps ~1 cm precision on an 8-bit AVR).
bool parseE7(const char* s, int32_t& out) {
  bool neg = false;
  if (*s == '-') {
    neg = true;
    s++;
  } else if (*s == '+') s++;
  if (*s < '0' || *s > '9') return false;
  int32_t whole = 0;
  while (*s >= '0' && *s <= '9') whole = whole * 10 + (*s++ - '0');
  int32_t frac = 0;
  uint8_t digits = 0;
  if (*s == '.') {
    s++;
    while (*s >= '0' && *s <= '9') {
      if (digits < 7) {
        frac = frac * 10 + (*s - '0');
        digits++;
      }
      s++;
    }
  }
  while (digits < 7) {
    frac *= 10;
    digits++;
  }
  int32_t v = whole * 10000000L + frac;
  out = neg ? -v : v;
  return true;
}

float wrap180(float a) {
  while (a > 180) a -= 360;
  while (a < -180) a += 360;
  return a;
}

int angleToUs(float deg) {
  deg = constrain(deg, 0, 180);
  return SERVO_MIN_US + (int)((SERVO_MAX_US - SERVO_MIN_US) * deg / 180.0 + 0.5);
}

float stepToward(float cur, float tgt, float maxStep) {
  float d = tgt - cur;
  if (d > maxStep) d = maxStep;
  if (d < -maxStep) d = -maxStep;
  return cur + d;
}

// ---- tracking ------------------------------------------------------------------------
void aimAt(int32_t latE7, int32_t lonE7, float alt) {
  float north = (float)(latE7 - homeLatE7) * 1e-7f * M_PER_DEG;
  float east = (float)(lonE7 - homeLonE7) * 1e-7f * M_PER_DEG * cosHomeLat;
  float dist = sqrt(north * north + east * east);
  float up = alt - homeAlt;

  // elevation 0..90 deg (targets below the horizon are held at horizontal)
  float elev = constrain(degrees(atan2(up, dist)), 0, 90);

  // pan: only update when far enough for the bearing to mean something
  float rel = 0;
  bool haveBearing = dist >= MIN_DISTANCE_M;
  if (haveBearing) {
    float bearing = degrees(atan2(east, north));         // 0 = N, 90 = E
    float relN = wrap180(bearing - PAN_CENTER_BEARING);  // -180..180, front-facing
    float relF = wrap180(relN + 180.0);                  // same, antenna flipped to the rear
    if (FULL_CIRCLE) {
      if (!flipped && fabs(relN) > 90.0 + FLIP_HYST) flipped = true;
      else if (flipped && fabs(relF) > 90.0 + FLIP_HYST) flipped = false;
    } else {
      flipped = false;
    }
    rel = constrain(flipped ? relF : relN, -90, 90);  // servo limit
    panTarget = 90 + (PAN_REVERSE ? -rel : rel);
  }

  // tilt: flipped = swing past vertical, antenna looks backwards
  float tiltAng = flipped ? 180.0 - elev : elev;  // 0..180
  tiltTarget = constrain(TILT_REVERSE ? TILT_ZERO_ANGLE - tiltAng : TILT_ZERO_ANGLE + tiltAng, 0, 180);
}

void handleLine(char* line) {
  // split: SATS,LAT,LON,ALT
  char* f[4];
  uint8_t n = 0;
  f[n++] = line;
  for (char* p = line; *p && n < 4; p++) {
    if (*p == ',') {
      *p = 0;
      f[n++] = p + 1;
    }
  }
  if (n != 4) return;

  int sats = atoi(f[0]);
  int32_t latE7, lonE7;
  if (!parseE7(f[1], latE7) || !parseE7(f[2], lonE7)) return;
  float alt = atof(f[3]);

  if (sats < MIN_SATS) return;           // bad fix: ignore, hold position
  if (latE7 == 0 && lonE7 == 0) return;  // no-fix placeholder

  if (!homeSet) {
    sumLat += latE7;
    sumLon += lonE7;
    sumAlt += alt;
    if (++homeCount >= HOME_SAMPLES) {
      homeLatE7 = (int32_t)(sumLat / homeCount);
      homeLonE7 = (int32_t)(sumLon / homeCount);
      homeAlt = sumAlt / homeCount;
      cosHomeLat = cos(radians(homeLatE7 * 1e-7));
      homeSet = true;
      digitalWrite(LED_BUILTIN, HIGH);
    }
    return;
  }
  aimAt(latE7, lonE7, alt);
}

void readSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (lineLen > 0) {
        lineBuf[lineLen] = 0;
        handleLine(lineBuf);
      }
      lineLen = 0;
    } else if (lineLen < sizeof(lineBuf) - 1) {
      lineBuf[lineLen++] = c;
    } else {
      lineLen = 0;  // overflow: drop the garbage line
    }
  }
}

// ---- Arduino -------------------------------------------------------------------------
void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(SERIAL_BAUD);
  panServo.attach(PAN_PIN, SERVO_MIN_US, SERVO_MAX_US);
  tiltServo.attach(TILT_PIN, SERVO_MIN_US, SERVO_MAX_US);
  panServo.writeMicroseconds(angleToUs(panNow));
  tiltServo.writeMicroseconds(angleToUs(tiltNow));
}

void loop() {
  readSerial();

  unsigned long now = millis();
  if (now - lastLoop >= LOOP_MS) {
    float maxStep = MAX_SLEW_DPS * (now - lastLoop) / 1000.0;
    lastLoop = now;
    panNow = stepToward(panNow, panTarget, maxStep);
    tiltNow = stepToward(tiltNow, tiltTarget, maxStep);
    panServo.writeMicroseconds(angleToUs(panNow));
    tiltServo.writeMicroseconds(angleToUs(tiltNow));
  }
}
