
#include "MultiMaxV4_Node.h"
#include "MultiMaxV4_Config.h"
#include <SoftwareSerial.h>
#include <EEPROM.h>

// ============================================================
// MultiMax V4 - TEST NODE
// Arduino Nano + MAX485
// ============================================================

#define NODE_ID       MM_NODE_ID
#define MASTER_ID     MM_MASTER_ID
#define RS485_RX      MM_RS485_RX
#define RS485_TX      MM_RS485_TX
#define RS485_DE_RE   MM_RS485_DE_RE
#define BAUD_RATE     MM_BAUD_RATE

#define TYPE_HELLO    0x01
#define TYPE_DATA     0x02
#define TYPE_COMMAND  0x03
#define TYPE_RESPONSE 0x04
#define TYPE_ACK      0x06
#define TYPE_ERROR    0x07
#define TYPE_REGISTER 0x10
#define TYPE_REGISTER_ACK 0x11
#define TYPE_ADDRESS_CONFLICT 0x12
#define TYPE_HEARTBEAT 0x15
#define TYPE_NODE_INFO 0x16
#define TYPE_NODE_CAPS 0x17

#define MAX_PAYLOAD   96
#define MAX_RAW       112
// 96-byte payload produces at most 106 COBS bytes; keep a 112-byte margin.
#define MAX_ENCODED   112

#define BUS_IDLE_MS   6
#define ACK_TIMEOUT   300
#define MAX_RETRIES   4

// Stage 3 identity. Change DEVICE_UID per physical Nano; it is persisted in EEPROM.
#define DEVICE_MODEL MM_DEVICE_MODEL
#define HARDWARE_VERSION MM_HARDWARE_VERSION
#define BOOTLOADER_VERSION MM_BOOTLOADER_VERSION
#define PROTOCOL_VERSION MM_PROTOCOL_VERSION
#define FIRMWARE_VERSION MM_FIRMWARE_VERSION
#define DEVICE_UID MM_DEVICE_UID
#define DATA_INTERVAL_MS MM_DATA_INTERVAL_MS
#define HEARTBEAT_INTERVAL_MS MM_HEARTBEAT_INTERVAL_MS

SoftwareSerial bus(RS485_RX, RS485_TX);

uint8_t txSequence = 0;
uint32_t lastRxByte = 0;
uint32_t lastTelemetry = 0;
uint32_t lastHeartbeat = 0;

uint8_t encodedBuffer[MAX_ENCODED];
uint8_t encodedLength = 0;
char persistentUid[24];
MultiMaxCommand pendingCommand;
bool commandPending = false;
bool discoveryPending = false;
uint32_t discoveryDueAt = 0;

// Forward declarations required because this file is compiled as C++, not as an Arduino .ino.
void pollBus();
void sendAck(uint8_t destination, uint8_t acknowledgedSequence);
void sendHello();
void sendNodeInfo();


volatile bool ackReceived = false;
volatile uint8_t ackSequence = 0;

// ------------------------------------------------------------
// CRC16 MODBUS
// ------------------------------------------------------------

uint16_t crc16(const uint8_t *data, uint16_t len) {
  uint16_t crc = 0xFFFF;

  for (uint16_t i = 0; i < len; i++) {
    crc ^= data[i];

    for (uint8_t j = 0; j < 8; j++) {
      if (crc & 1) {
        crc = (crc >> 1) ^ 0xA001;
      } else {
        crc >>= 1;
      }
    }
  }

  return crc;
}

// ------------------------------------------------------------
// COBS ENCODING
// ------------------------------------------------------------

uint8_t cobsEncode(
  const uint8_t *input,
  uint8_t length,
  uint8_t *output
) {
  uint8_t readIndex = 0;
  uint8_t writeIndex = 1;
  uint8_t codeIndex = 0;
  uint8_t code = 1;

  while (readIndex < length) {
    if (input[readIndex] == 0) {
      output[codeIndex] = code;
      code = 1;
      codeIndex = writeIndex++;
      readIndex++;
    } else {
      output[writeIndex++] = input[readIndex++];

      code++;

      if (code == 0xFF) {
        output[codeIndex] = code;
        code = 1;
        codeIndex = writeIndex++;
      }
    }
  }

  output[codeIndex] = code;
  return writeIndex;
}

void loadPersistentUid() {
  uint8_t length = EEPROM.read(0);
  if (length == 0 || length >= sizeof(persistentUid)) {
    length = strlen(DEVICE_UID);
    EEPROM.update(0, length);
    for (uint8_t i = 0; i < length; i++) EEPROM.update(i + 1, DEVICE_UID[i]);
  }
  for (uint8_t i = 0; i < length; i++) persistentUid[i] = EEPROM.read(i + 1);
  persistentUid[length] = '\0';
}

int16_t cobsDecode(
  const uint8_t *input,
  uint8_t length,
  uint8_t *output
) {
  uint8_t readIndex = 0;
  uint8_t writeIndex = 0;

  while (readIndex < length) {
    uint8_t code = input[readIndex++];

    if (code == 0) return -1;

    for (uint8_t i = 1; i < code; i++) {
      if (readIndex >= length) return -1;
      output[writeIndex++] = input[readIndex++];
    }

    if (code != 0xFF && readIndex < length) {
      output[writeIndex++] = 0;
    }

    if (writeIndex >= MAX_RAW) return -1;
  }

  return writeIndex;
}

// ------------------------------------------------------------
// RS485 DIRECTION
// ------------------------------------------------------------

void setTransmit(bool enabled) {
  digitalWrite(RS485_DE_RE, enabled ? HIGH : LOW);
}

// ------------------------------------------------------------
// PHYSICAL TRANSMISSION
// ------------------------------------------------------------

void transmitBytes(const uint8_t *data, uint8_t length) {
  setTransmit(true);
  delayMicroseconds(500);

  bus.write(data, length);
  bus.write((uint8_t)0x00);
  bus.flush();

  delayMicroseconds(500);
  setTransmit(false);
}

// ------------------------------------------------------------
// BUS ACCESS - CSMA/CA
// ------------------------------------------------------------

bool waitForFreeBus(uint16_t timeoutMs = 1000) {
  uint32_t started = millis();

  while (millis() - started < timeoutMs) {
    pollBus();

    if (millis() - lastRxByte >= BUS_IDLE_MS) {
      uint16_t backoff = random(1, 31);
      delay(backoff);

      pollBus();

      if (millis() - lastRxByte >= BUS_IDLE_MS) {
        return true;
      }
    }

    delay(1);
  }

  return false;
}

// ------------------------------------------------------------
// FRAME FORMAT
//
// VERSION     1 byte
// SOURCE      1 byte
// DESTINATION 1 byte
// TYPE        1 byte
// SEQUENCE    1 byte
// LENGTH      2 bytes
// PAYLOAD     variable
// CRC16       2 bytes
//
// Entire frame is COBS encoded and terminated with 0x00.
// ------------------------------------------------------------

bool sendFrame(
  uint8_t destination,
  uint8_t type,
  const uint8_t *payload,
  uint16_t payloadLength,
  bool requireAck
) {
  if (payloadLength > MAX_PAYLOAD) return false;

  uint8_t sequence = txSequence++;
  ackReceived = false;

  uint8_t raw[MAX_RAW];

  raw[0] = 1;
  raw[1] = NODE_ID;
  raw[2] = destination;
  raw[3] = type;
  raw[4] = sequence;
  raw[5] = payloadLength & 0xFF;
  raw[6] = (payloadLength >> 8) & 0xFF;

  for (uint16_t i = 0; i < payloadLength; i++) {
    raw[7 + i] = payload[i];
  }

  uint16_t crc = crc16(raw, 7 + payloadLength);

  raw[7 + payloadLength] = crc & 0xFF;
  raw[8 + payloadLength] = crc >> 8;

  uint8_t encoded[MAX_ENCODED];

  uint8_t encodedLen = cobsEncode(
    raw,
    9 + payloadLength,
    encoded
  );
  

  for (uint8_t attempt = 0; attempt < (requireAck ? MAX_RETRIES : 1); attempt++) {
    if (!waitForFreeBus()) {
      continue;
    }

    transmitBytes(encoded, encodedLen);

    if (!requireAck) return true;

    uint32_t started = millis();

    while (millis() - started < ACK_TIMEOUT) {
      pollBus();

      // ACK is handled by handleFrame().
      if (ackReceived && ackSequence == sequence) {
        ackReceived = false;
        return true;
      }

      delay(1);
    }

    Serial.print(F("ACK timeout, retry "));
    Serial.println(attempt + 1);

    delay(random(10, 50));
  }

  Serial.println(F("Transmission failed"));
  return false;
}



// ------------------------------------------------------------
// FRAME HANDLING
// ------------------------------------------------------------

void handleFrame(const uint8_t *raw, uint16_t length) {
  if (length < 9) return;

  uint8_t version = raw[0];
  uint8_t source = raw[1];
  uint8_t destination = raw[2];
  uint8_t type = raw[3];
  uint8_t sequence = raw[4];

  

  uint16_t payloadLength =
    raw[5] | ((uint16_t)raw[6] << 8);

  if (version != 1) return;
  if (destination != NODE_ID && destination != 0xFF) return;
  if (length != 9 + payloadLength) return;

  uint16_t receivedCrc =
    raw[7 + payloadLength] |
    ((uint16_t)raw[8 + payloadLength] << 8);

  uint16_t calculatedCrc = crc16(raw, 7 + payloadLength);

  Serial.print(F("RX FRAME: SRC="));
Serial.print(source);
Serial.print(F(" DST="));
Serial.print(destination);
Serial.print(F(" TYPE=0x"));
Serial.print(type, HEX);
Serial.print(F(" SEQ="));
Serial.print(sequence);
Serial.print(F(" LEN="));
Serial.println(payloadLength);



  if (receivedCrc != calculatedCrc) {
  Serial.print(F("CRC ERROR: received=0x"));
  Serial.print(receivedCrc, HEX);
  Serial.print(F(" calculated=0x"));
  Serial.println(calculatedCrc, HEX);
  return;
}



  if (type == TYPE_ACK) {
    if (source == MASTER_ID &&
        destination == NODE_ID) {
        ackSequence = sequence;
        ackReceived = true;
    }

    return;
    }

  // Confirm every valid message addressed to this node.
  if (destination == NODE_ID) {
    //uint8_t ackPayload[1] = { sequence };

    // ACK frame sequence field contains acknowledged sequence.
    sendAck(source, sequence);
  }

  if (type == TYPE_COMMAND) {
    Serial.print(F("COMMAND from Master: "));

    for (uint16_t i = 0; i < payloadLength; i++) {
      Serial.write(raw[7 + i]);
    }

    Serial.println();
    memset(&pendingCommand, 0, sizeof(pendingCommand));
    char commandText[97];
    uint16_t commandLength = payloadLength < sizeof(commandText) - 1 ? payloadLength : sizeof(commandText) - 1;
    memcpy(commandText, &raw[7], commandLength);
    commandText[commandLength] = '\0';
    const char *text = commandText;
    const char *name = strstr(text, "name=");
    const char *relay = strstr(text, "relay=");
    const char *state = strstr(text, "state=");
    if (name) sscanf(name + 5, "%15[^; ]", pendingCommand.name);
    if (relay) pendingCommand.relay = (uint8_t)atoi(relay + 6);
    if (state) sscanf(state + 6, "%7[^; ]", pendingCommand.state);
    if (pendingCommand.name[0] == '\0') sscanf(text, "%15s", pendingCommand.name);
    commandPending = pendingCommand.name[0] != '\0';
    if (!strcmp(pendingCommand.name, "DISCOVERY")) {
      // Schedule a separate response slot. Do not block inside the RX handler:
      // at 9600 bps the complete discovery exchange takes much longer than 25 ms.
      const uint8_t discoverySlot = (NODE_ID > 0) ? ((NODE_ID - 1) % 8) : 0;
      discoveryDueAt = millis() + 250UL * discoverySlot;
      discoveryPending = true;
      commandPending = false;
    }
  }
}

// ------------------------------------------------------------
// ACK TRANSMISSION
// ------------------------------------------------------------

void sendAck(uint8_t destination, uint8_t acknowledgedSequence) {
  uint8_t raw[9];

  raw[0] = 1;
  raw[1] = NODE_ID;
  raw[2] = destination;
  raw[3] = TYPE_ACK;
  raw[4] = acknowledgedSequence;
  raw[5] = 0;
  raw[6] = 0;

  uint16_t crc = crc16(raw, 7);

  raw[7] = crc & 0xFF;
  raw[8] = crc >> 8;

  uint8_t encoded[MAX_ENCODED];
  uint8_t encodedLen = cobsEncode(raw, 9, encoded);

  delay(3);
  transmitBytes(encoded, encodedLen);
}

// ------------------------------------------------------------
// RECEIVE PROCESSING
// ------------------------------------------------------------

void pollBus() {
  while (bus.available()) {
    uint8_t value = bus.read();
    lastRxByte = millis();

    if (value == 0) {
      if (encodedLength > 0) {
        uint8_t raw[MAX_RAW];

        int16_t rawLength = cobsDecode(
          encodedBuffer,
          encodedLength,
          raw
        );

        if (rawLength > 0) {
          handleFrame(raw, rawLength);
        }

        encodedLength = 0;
      }
    } else {
      if (encodedLength < MAX_ENCODED) {
        encodedBuffer[encodedLength++] = value;
      } else {
        encodedLength = 0;
      }
    }
  }
}

// ------------------------------------------------------------
// APPLICATION
// ------------------------------------------------------------

void sendHello() {
  char message[96];
  snprintf(message, sizeof(message), "uid=%s;model=%s;fw=%u;proto=%u;addr=%u", persistentUid, DEVICE_MODEL, FIRMWARE_VERSION, PROTOCOL_VERSION, NODE_ID);

  sendFrame(
    MASTER_ID,
    TYPE_HELLO,
    (const uint8_t*)message,
    strlen(message),
    true
  );
}

void sendHeartbeat() {
  char message[64];
  snprintf(message, sizeof(message), "uid=%s;uptime=%lu;fw=%u", persistentUid, millis() / 1000UL, FIRMWARE_VERSION);
  sendFrame(MASTER_ID, TYPE_HEARTBEAT, (const uint8_t*)message, strlen(message), false);
}

void sendNodeInfo() {
  char message[96];
  snprintf(message, sizeof(message), "uid=%s;id=%u;fw=%u;hw=%u;uptime=%lu;bootloader=%u;proto=%u", persistentUid, NODE_ID, FIRMWARE_VERSION, HARDWARE_VERSION, millis() / 1000UL, BOOTLOADER_VERSION, PROTOCOL_VERSION);
  sendFrame(MASTER_ID, TYPE_NODE_INFO, (const uint8_t*)message, strlen(message), true);
  const char capabilities[] = "uid=%s;commands=GET_STATUS,REBOOT,SET_TIME,SET_STATUS;devices=relay:1,led:1";
  char caps[96];
  snprintf(caps, sizeof(caps), capabilities, persistentUid);
  sendFrame(MASTER_ID, TYPE_NODE_CAPS, (const uint8_t*)caps, strlen(caps), true);
}

void sendTelemetry() {
  char message[64];

  int temperature = random(220, 350);
  int voltage = random(110, 130);

  snprintf(
    message,
    sizeof(message),
    "temperature:%d;voltage:%d",
    temperature,
    voltage
  );

  sendFrame(
    MASTER_ID,
    TYPE_DATA,
    (const uint8_t*)message,
    strlen(message),
    true
  );
}

// ------------------------------------------------------------
// SETUP / LOOP
// ------------------------------------------------------------

void MultiMaxV4Node::begin() {
  pinMode(RS485_DE_RE, OUTPUT);
  setTransmit(false);

  Serial.begin(115200);
  bus.begin(BAUD_RATE);
  loadPersistentUid();

  randomSeed(analogRead(A0));

  Serial.println(F("MultiMax V4 - Nano Node"));
  delay(1000);

  sendHello();
  sendNodeInfo();
}

void MultiMaxV4Node::update() {
  pollBus();

  if (discoveryPending && (int32_t)(millis() - discoveryDueAt) >= 0) {
    discoveryPending = false;
    sendHello();
    sendNodeInfo();
  }

  if (millis() - lastTelemetry >= DATA_INTERVAL_MS) {
    lastTelemetry = millis();
    sendTelemetry();
  }

  if (millis() - lastHeartbeat >= HEARTBEAT_INTERVAL_MS) {
    lastHeartbeat = millis();
    sendHeartbeat();
  }
}

bool MultiMaxV4Node::readCommand(MultiMaxCommand &command) {
  if (!commandPending) return false;
  command = pendingCommand;
  commandPending = false;
  return true;
}
