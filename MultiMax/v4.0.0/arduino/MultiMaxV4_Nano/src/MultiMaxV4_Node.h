#pragma once
#include <Arduino.h>
struct MultiMaxCommand { char name[16]; uint8_t relay; char state[8]; };
class MultiMaxV4Node { public: void begin(); void update(); bool readCommand(MultiMaxCommand &command); };
