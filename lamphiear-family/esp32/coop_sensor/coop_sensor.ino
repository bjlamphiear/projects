/*
  Lamphiear Family coop sensor (ESP32, Arduino IDE)

  Sends temperature, humidity, and door state to the family site every 5 minutes.
  The /chickens page shows them.

  Hardware (adjust pins below):
    - DHT22 (AM2302) temp/humidity sensor: data -> GPIO 4 (10k pull-up to 3.3V if your board lacks one)
    - Magnetic reed switch on the coop door: one leg -> GPIO 27, other leg -> GND
        (closed door = magnet near switch = pin reads LOW)

  Libraries (Arduino Library Manager):
    - "DHT sensor library" by Adafruit (+ "Adafruit Unified Sensor")
    - ArduinoJson by Benoit Blanchon (v7)

  Any extra field you add to the JSON (waterLevel, feedLevel, eggsToday, light, heater,
  outsideTempF...) shows up on the page automatically.
*/
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <DHT.h>

// ---------- settings ----------
const char *WIFI_SSID = "YOUR_WIFI";
const char *WIFI_PASS = "YOUR_WIFI_PASSWORD";

// Post straight to the server on your home network (simplest, no HTTPS needed):
const char *POST_URL = "http://192.168.1.50:3000/api/coop/reading";
// Must match COOP_API_KEY in the server's .env
const char *COOP_KEY = "PASTE_COOP_API_KEY_HERE";

const int DHT_PIN = 4;
const int DOOR_PIN = 27;
const unsigned long INTERVAL_MS = 5UL * 60UL * 1000UL;
// ------------------------------

DHT dht(DHT_PIN, DHT22);
unsigned long lastSend = 0;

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

  HTTPClient http;
  http.begin(POST_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Coop-Key", COOP_KEY);
  int code = http.POST(body);
  Serial.printf("POST %s -> %d\n", body.c_str(), code);
  http.end();
}

void setup() {
  Serial.begin(115200);
  pinMode(DOOR_PIN, INPUT_PULLUP);
  dht.begin();
  connectWifi();
  delay(2000);  // DHT22 needs a moment after power-up
  sendReading();
  lastSend = millis();
}

void loop() {
  if (millis() - lastSend >= INTERVAL_MS) {
    connectWifi();
    if (WiFi.status() == WL_CONNECTED) sendReading();
    lastSend = millis();
  }
  delay(1000);
}
