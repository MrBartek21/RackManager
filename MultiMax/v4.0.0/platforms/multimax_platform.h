#pragma once
#include <stdint.h>

// Common API for all MultiMax V4 platform ports.
typedef struct { uint8_t source, destination, type, sequence; uint16_t length; const uint8_t *payload; } MultiMaxFrame;
uint16_t multimax_crc16_modbus(const uint8_t *data, uint16_t length);
uint8_t multimax_cobs_encode(const uint8_t *input, uint8_t length, uint8_t *output);
int16_t multimax_cobs_decode(const uint8_t *input, uint8_t length, uint8_t *output, uint8_t capacity);
void multimax_send(const MultiMaxFrame *frame);
void multimax_on_frame(const MultiMaxFrame *frame);
