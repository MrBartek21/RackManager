// MultiMax V4 ESP32 reference port.
#include "multimax_platform.h"
#define NODE_ID 5
#define MASTER_ID 1
#define RS485_RX 16
#define RS485_TX 17
#define RS485_DE_RE 4
#define BAUD_RATE 9600

HardwareSerial MultiMaxSerial(2);
void setup() { pinMode(RS485_DE_RE, OUTPUT); digitalWrite(RS485_DE_RE, LOW); MultiMaxSerial.begin(BAUD_RATE, SERIAL_8N1, RS485_RX, RS485_TX); }
void loop() { multimax_on_frame(nullptr); }
