#include "src/MultiMaxV4_Node.h"
MultiMaxV4Node node;
void setup() { node.begin(); }
void loop() {
  node.update();
  MultiMaxCommand command;
  while (node.readCommand(command)) {
    if (!strcmp(command.name, "GET_STATUS")) Serial.println(F("CMD GET_STATUS"));
    else if (!strcmp(command.name, "REBOOT")) Serial.println(F("CMD REBOOT"));
    else if (!strcmp(command.name, "SET_TIME")) Serial.println(F("CMD SET_TIME"));
    else if (!strcmp(command.name, "SET_STATUS")) {
      Serial.print(F("CMD SET_STATUS relay=")); Serial.print(command.relay);
      Serial.print(F(" state=")); Serial.println(command.state);
      // Tutaj podłącz fizyczne sterowanie przekaźnikiem/LED.
    } else { Serial.print(F("UNKNOWN COMMAND: ")); Serial.println(command.name); }
  }
}
