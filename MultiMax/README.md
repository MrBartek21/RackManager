# MultiMax

Aktualne wydanie: **v4.0.0**

To jest czysty pakiet produkcyjny MultiMax V4.0. W repozytorium znajdują się wyłącznie aktualne pliki wydania — bez kopii testowych, starych etapów i eksperymentalnych wersji.

## Zawartość

- `v4.0.0/arduino/MultiMaxV4_Nano/` — Arduino Nano / ATmega328P. Otwórz `MultiMaxV4_Nano.ino`.
- `v4.0.0/raspberry-pi/` — Master Raspberry Pi / Node.js.
- `v4.0.0/platforms/` — porty referencyjne ATmega8 i ESP32.
- `v4.0.0/docs/PROTOCOL.md` — specyfikacja protokołu i połączeń.

## Parametry produkcyjne

RS-485 half-duplex, 9600 8N1, COBS, CRC16 Modbus. Nano: RX D3, TX D2, DE/RE D8. Raspberry Pi: `/dev/serial0`, DE/RE GPIO18. Master ID: 1. Node3: 500 ms; Node2: 1000 ms.

## Wersja

Wersja jest oznaczona w nazwie katalogu `v4.0.0` oraz w pliku `VERSION`.

Przed publikacją wykonaj kompilację Arduino IDE i test fizycznej magistrali. Porty ATmega8/ESP32 są referencyjne i wymagają osobnej walidacji sprzętowej.
