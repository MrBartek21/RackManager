'use strict';

const http = require('node:http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const config = require('./config');
const api = require('./routes/api');

const buzzerManager = require('./managers/buzzerManager');
const displayManager = require('./managers/displayManager');
const ledManager = require('./managers/ledManager');
const relayManager = require('./managers/relayManager');



const { getStatus } = require('./services/statusService');
const { addEvent } = require('./services/eventService');
//const multiMaxTransport = require('./services/multimaxTransport');



const app = express();
const server = http.createServer(app);
const webSocketServer = new WebSocketServer({ server, path: '/ws' });



ledManager.init();
relayManager.init();

displayManager.startup().catch(error => {
  console.error('[DISPLAY] Startup error:', error.message);
  addEvent({ title: '[DISPLAY] Startup error', detail: error.message, kind: 'red-dot' });
});



//multiMaxTransport.start();
const statusTimer = setInterval(() => {
  const status = JSON.stringify(getStatus());
  const metrics = JSON.parse(status);
  //console.log(metrics.system.cpuTemp);
  ledManager.set('act', true);
  displayManager.showNumber(metrics.system.cpuTemp);
  for (const socket of webSocketServer.clients) {
    if (socket.readyState === WebSocket.OPEN) socket.send(status);
    ledManager.set('act', false);
  }
}, config.updateIntervalMs);




app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use('/api', api);
app.use(express.static(config.staticDirectory, { extensions: ['html'] }));

webSocketServer.on('connection', (socket) => { socket.send(JSON.stringify(getStatus())); });

server.listen(config.port, config.host, () => {
  console.log(`RackManager działa: http://localhost:${config.port}`);
  buzzerManager.play('startup');
  ledManager.set('ok', true);
});

addEvent({ title: 'Uruchomiono serwer RackManager', detail: `Adres IP ${config.host + ':' + config.port}.`, kind: 'green-dot' });

function shutdown() {
  clearInterval(statusTimer);
  //multiMaxTransport.stop();
  webSocketServer.close();
  ledManager.shutdown();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
