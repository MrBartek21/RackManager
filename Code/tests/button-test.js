'use strict';

const { RIO } = require('rpi-io');

const BUTTON_GPIO = 25;

const button = new RIO(BUTTON_GPIO, 'input', {
  bias: 'disable'
});

let previousState = null;

console.log(`[BUTTON] Nasłuch GPIO${BUTTON_GPIO}`);

setInterval(() => {
  const state = button.read();

  if (state !== previousState) {
    previousState = state;

    console.log(
      `[BUTTON] ${state ? 'HIGH - ZWOLNIONY' : 'LOW - WCIŚNIĘTY'}`
    );
  }
}, 50);

process.on('SIGINT', () => {
  button.close();
  process.exit(0);
});