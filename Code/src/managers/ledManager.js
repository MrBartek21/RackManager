
'use strict';

const config = require('../config');
const { RIO } = require('rpi-io');

// --------------------------------------------------
// Konfiguracja
// --------------------------------------------------

const LED_PINS = {
  power: config.powerLedGpio,
  ok: config.okLedGpio,
  act: config.actLedGpio,
};

const leds = {};
let initialized = false;

// --------------------------------------------------
// Inicjalizacja
// --------------------------------------------------

function init() {
  if (initialized) return;

  try {
    for (const [name, pin] of Object.entries(LED_PINS)) {
      if (!Number.isInteger(pin) || pin < 0 || pin > 53) {
        throw new Error(`Nieprawidłowy GPIO dla ${name}: ${pin}`);
      }

      leds[name] = new RIO(pin, 'output', {
        value: 0,
      });
    }

    initialized = true;

    console.log(
      `[LED] POWER=${LED_PINS.power}, OK=${LED_PINS.ok}, ACT=${LED_PINS.act}`
    );
  } catch (error) {
    shutdown();
    throw error;
  }
}

// --------------------------------------------------
// Sterowanie
// --------------------------------------------------

function set(name, state) {
  if (!initialized) {
    throw new Error('[LED] Najpierw wywołaj init().');
  }

  if (!leds[name]) {
    throw new Error(`[LED] Nieznana dioda: ${name}`);
  }

  leds[name].write(state ? 1 : 0);
}

function on(name) {
  set(name, true);
}

function off(name) {
  set(name, false);
}

function toggle(name) {
  if (!initialized || !leds[name]) {
    throw new Error(`[LED] Dioda ${name} nie jest dostępna.`);
  }

  const state = !Boolean(leds[name].read());
  set(name, state);

  return state;
}

// --------------------------------------------------
// Zamykanie
// --------------------------------------------------

function shutdown() {
  for (const led of Object.values(leds)) {
    try {
      led.write(0);
      led.close();
    } catch (error) {
      console.error('[LED] Błąd:', error.message);
    }
  }

  for (const name of Object.keys(leds)) {
    delete leds[name];
  }

  initialized = false;
}

// --------------------------------------------------
// Eksport
// --------------------------------------------------

module.exports = {
  init,
  set,
  on,
  off,
  toggle,
  shutdown,
};
