// MultiMax V4 ATmega8 reference port.
// Hardware adapter: SoftwareSerial-compatible UART and MAX485 DE/RE.
#include "multimax_platform.h"
#define NODE_ID 4
#define MASTER_ID 1
#define RS485_RX 3
#define RS485_TX 2
#define RS485_DE_RE 8
#define BAUD_RATE 9600
#define MAX_PAYLOAD 64

void setup() {
  pinMode(RS485_DE_RE, OUTPUT); digitalWrite(RS485_DE_RE, LOW);
  // Connect the ATmega8 UART adapter here; use the same COBS/CRC frame API.
}
void loop() { multimax_on_frame(nullptr); }
