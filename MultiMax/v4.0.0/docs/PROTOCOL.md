# MultiMax V4.0 protocol

Physical layer: RS-485 half-duplex, 9600 baud, 8N1. Frame delimiter: COBS encoded frame terminated by `0x00`. CRC: CRC16 Modbus, polynomial `0xA001`, initial value `0xFFFF`, little-endian CRC.

Raw frame:

`VERSION(1) SOURCE(1) DESTINATION(1) TYPE(1) SEQUENCE(1) LENGTH(2 LE) PAYLOAD(0..96) CRC(2 LE)`

Types: `0x01 HELLO`, `0x02 DATA`, `0x03 COMMAND`, `0x04 RESPONSE`, `0x06 ACK`, `0x07 ERROR`, `0x10 REGISTER`, `0x11 REGISTER_ACK`, `0x12 ADDRESS_CONFLICT`, `0x15 HEARTBEAT`, `0x16 NODE_INFO`, `0x17 NODE_CAPS`.

`NODE_INFO` payload is UTF-8 key/value text: `uid=...;id=...;fw=...;hw=...;uptime=seconds;bootloader=...`. `NODE_CAPS` carries `uid=...;commands=GET_STATUS,REBOOT,SET_TIME,SET_STATUS;devices=relay:1,led:1`. The Master merges both records in the device registry. The Node sends both after startup and the Master acknowledges them using normal ACK frames.

IDs: Master `1`, Node range `2..32`, broadcast `0xFF`. ACK uses the sequence number of the acknowledged frame and has an empty payload. Nodes use CSMA/CA, ACK timeout and up to four retries.

Hardware: Nano RX D3, TX D2, DE/RE D8; Raspberry Pi `/dev/serial0`, DE/RE GPIO18 through `rpi-io`/RIO. ATmega8 and ESP32 pins are port defaults and require board-level verification.
