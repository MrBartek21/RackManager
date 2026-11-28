
'use strict';

const config = require('../config');
const { RIO } = require('rpi-io');

// --------------------------------------------------
// Konfiguracja przekaźników
// --------------------------------------------------

const relays = {
  1: {
    gpio: config.relay1Gpio,
    state: false,
    pin: null,
  },
  2: {
    gpio: config.relay2Gpio,
    state: false,
    pin: null,
  },
};

let initialized = false;

// --------------------------------------------------
// Inicjalizacja
// --------------------------------------------------

function init() {
  if (initialized) return;

  try {
    for (const [id, relay] of Object.entries(relays)) {
      if (!Number.isInteger(relay.gpio) || relay.gpio < 0 || relay.gpio > 53) {
        throw new Error(`Nieprawidłowy GPIO przekaźnika ${id}: ${relay.gpio}`);
      }

      relay.pin = new RIO(relay.gpio, 'output', {
        value: 0,
      });
    }

    initialized = true;

    console.log('[RELAY] Zainicjalizowano przekaźniki');
  } catch (error) {
    shutdown();
    throw error;
  }
}

// --------------------------------------------------
// Sterowanie
// --------------------------------------------------

function setRelay(id, state) {
  const relay = relays[id];

  if (!relay) {
    throw new Error(`Nieznany przekaźnik: ${id}`);
  }

  if (!initialized) {
    throw new Error('[RELAY] Najpierw wywołaj init().');
  }

  state = Boolean(state);

  if (relay.state === state) {
    return relay.state;
  }

  relay.pin.write(state ? 1 : 0);
  relay.state = state;

  return relay.state;
}

function toggleRelay(id) {
  const relay = relays[id];

  if (!relay) {
    throw new Error(`Nieznany przekaźnik: ${id}`);
  }

  return setRelay(id, !relay.state);
}

// --------------------------------------------------
// Odczyt stanu
// --------------------------------------------------

function getRelayState(id) {
  const relay = relays[id];

  if (!relay) {
    throw new Error(`Nieznany przekaźnik: ${id}`);
  }

  return relay.state;
}

function getAllRelayStates() {
  return Object.fromEntries(
    Object.entries(relays).map(([id, relay]) => [
      id,
      relay.state,
    ])
  );
}

// --------------------------------------------------
// Zamykanie
// --------------------------------------------------

function shutdown() {
  for (const relay of Object.values(relays)) {
    if (relay.pin) {
      try {
        relay.pin.write(0);
        relay.pin.close();
      } catch (error) {
        console.error('[RELAY] Błąd zamykania:', error.message);
      }

      relay.pin = null;
    }

    relay.state = false;
  }

  initialized = false;
}

// --------------------------------------------------
// Eksport
// --------------------------------------------------

module.exports = {
  init,
  setRelay,
  toggleRelay,
  getRelayState,
  getAllRelayStates,
  shutdown,
};
