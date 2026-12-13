/*
  Lamphiear Family coop controller (ESP32, Arduino IDE)

  - Sends temperature, humidity and door state to the family site every 5 minutes.
  - Polls the site every 2 seconds for jobs from the /chickens page:
      "feed"   -> swings a servo to open the treat dispenser, then closes it
      "lights" -> switches a relay on for a few seconds
  - The page shows "Coop online" while this sketch is polling.

  Hardware (adjust pins below):
    - DHT22 (AM2302) temp/humidity: data -> GPIO 4
    - Reed switch on the coop door: one leg -> GPIO 27, other leg -> GND
    - Servo for the feeder flap/auger: signal -> GPIO 18
        Power a servo from a separate 5 V supply (tie its GND to the ESP32 GND).
        An MG996R or similar metal-gear servo copes with feed better than an SG90.
    - Relay module for the coop light: IN -> GPIO 26
        Use a proper relay module rated for your light. For mains (120 V) lights, use an
        enclosed smart-plug-style relay or a low-voltage 12 V LED light instead of wiring mains yourself.

  Libraries (Arduino Library Manager):
    - "DHT sensor library" by Adafruit (+ "Adafruit Unified Sensor")
    - ArduinoJson by Benoit Blanchon (v7)
    - ESP32Servo by Kevin Harrington
*/
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <ESP32Servo.h>

// ---------- settings ----------
const char *WIFI_SSID = "YOUR_WIFI";
const char *WIFI_PASS = "YOUR_WIFI_PASSWORD";

// The server on your home network (no HTTPS needed on the LAN)
const char *SERVER = "http://192.168.1.50:3000";
// Must match COOP_API_KEY in the server's .env
const char *COOP_KEY = "PASTE_COOP_API_KEY_HERE";

const int DHT_PIN = 4;
const int DOOR_PIN = 27;
const int SERVO_PIN = 18;
const int LIGHT_PIN = 26;
const bool RELAY_ACTIVE_LOW = true;   // most cheap relay boards switch on with LOW

// Feeder tuning: how far to open and for how long. Test with a cup of feed and adjust.
const int SERVO_CLOSED = 0;
const int SERVO_OPEN = 90;
const int FEED_OPEN_MS = 600;

const unsigned long SENSOR_INTERVAL_MS = 5UL * 60UL * 1000UL;
const unsigned long POLL_INTERVAL_MS = 2000UL;
// ------------------------------

DHT dht(DHT_PIN, DHT22);
Servo feeder;
unsigned long lastSensor = 0, lastPoll = 0, lightsOffAt = 0;

void setLight(bool on) {
  digitalWrite(LIGHT_PIN, (on ^ RELAY_ACTIVE_LOW) ? HIGH : LOW);
}

void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Connecting to Wi-Fi");
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) {
    delay(500);
    Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? " connected" : " failed");
}

int request(const char *method, const String &path, const String &body, String *response) {
  HTTPClient http;
  http.setTimeout(5000);
  http.begin(String(SERVER) + path);
  http.addHeader("X-Coop-Key", COOP_KEY);
  if (body.length()) http.addHeader("Content-Type", "application/json");
  int code = strcmp(method, "GET") == 0 ? http.GET() : http.POST(body);
  if (response && code > 0) *response = http.getString();
  http.end();
  return code;
}

void sendReading() {
  JsonDocument doc;
  float tF = dht.readTemperature(true);
  float h = dht.readHumidity();
  if (!isnan(tF)) doc["tempF"] = round(tF * 10) / 10.0;
  if (!isnan(h)) doc["humidity"] = round(h);
  doc["door"] = digitalRead(DOOR_PIN) == LOW ? "Closed" : "Open";
  doc["rssi"] = WiFi.RSSI();
  String body;
  serializeJson(doc, body);
  Serial.printf("reading %s -> %d\n", body.c_str(), request("POST", "/api/coop/reading", body, nullptr));
}

void dropFeed() {
  feeder.write(SERVO_OPEN);
  delay(FEED_OPEN_MS);
  feeder.write(SERVO_CLOSED);
  delay(400);
}

void pollCommands() {
  String resp;
  if (request("GET", "/api/coop/device/commands", "", &resp) != 200) return;
  JsonDocument doc;
  if (deserializeJson(doc, resp)) return;
  for (JsonObject cmd : doc["commands"].as<JsonArray>()) {
    const char *id = cmd["id"] | "";
    const char *type = cmd["type"] | "";
    bool ok = true;
    Serial.printf("job %s %s\n", id, type);
    if (strcmp(type, "feed") == 0) {
      dropFeed();
    } else if (strcmp(type, "lights") == 0) {
      setLight(true);
      lightsOffAt = millis() + (unsigned long)(cmd["seconds"] | 5) * 1000UL;
    } else {
      ok = false;
    }
    request("POST", "/api/coop/device/ack", String("{\"id\":\"") + id + "\",\"ok\":" + (ok ? "true" : "false") + "}", nullptr);
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(DOOR_PIN, INPUT_PULLUP);
  pinMode(LIGHT_PIN, OUTPUT);
  setLight(false);
  feeder.attach(SERVO_PIN);
  feeder.write(SERVO_CLOSED);
  dht.begin();
  connectWifi();
  delay(2000);  // DHT22 needs a moment after power-up
  sendReading();
  lastSensor = millis();
}

void loop() {
  unsigned long now = millis();
  if (lightsOffAt && (long)(now - lightsOffAt) >= 0) {
    setLight(false);
    lightsOffAt = 0;
  }
  if (WiFi.status() != WL_CONNECTED) {
    connectWifi();
    return;
  }
  if (now - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = now;
    pollCommands();
  }
  if (now - lastSensor >= SENSOR_INTERVAL_MS) {
    lastSensor = now;
    sendReading();
  }
  delay(20);
}
