
'use strict';

const MultiMaxManager = require('./src/managers/multimaxManager');

const bus = new MultiMaxManager({
  path: '/dev/serial0',
  baudRate: 9600,
  dePin: 18,
  logging: true,
});

bus.on('ready', () => {
  console.log('[APP] MultiMax gotowy');
});

bus.on('frame', frame => {
  console.log('[APP] RX:', frame.type, frame);
});

bus.on('sent', frame => {
  console.log('[APP] TX:', frame.type, 'do adresu', frame.destination);
});

bus.on('deviceDiscovered', device => {
  console.log('[APP] WYKRYTO URZĄDZENIE:', device);
});

bus.on('heartbeat', heartbeat => {
  console.log('[APP] HEARTBEAT:', heartbeat);
});

bus.on('invalidFrame', data => {
  console.log('[APP] NIEPRAWIDŁOWA RAMKA:', data);
});

bus.on('idConflict', data => {
  console.log('[APP] KONFLIKT ID:', data);
});

bus.on('error', error => {
  console.error('[APP] BŁĄD:', error);
});

async function start() {
  try {
    await bus.begin(9600, 0);
  } catch (error) {
    console.error('[APP] Nie udało się uruchomić MultiMax:', error);
    process.exit(1);
  }
}

process.on('SIGINT', async () => {
  console.log('\n[APP] Zatrzymywanie MultiMax...');

  await bus.stop();

  process.exit(0);
});

start();
