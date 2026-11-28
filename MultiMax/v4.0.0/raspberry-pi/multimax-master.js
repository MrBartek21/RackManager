
'use strict';

// ============================================================
// MultiMax V4 - RASPBERRY PI MASTER
// RS485 + UART + GPIO
// ============================================================

const { SerialPort } = require('serialport');
const readline = require('readline');
const { RIO } = require('rpi-io');

const PORT_PATH = '/dev/serial0';
const BAUD_RATE = 9600;

const MASTER_ID = 1;

// RS485 direction control
const direction = new RIO(18, 'output', { value: 0 });

function setTransmit(enabled) {
  direction.write(enabled ? 1 : 0);
}

const TYPE_HELLO = 0x01;
const TYPE_DATA = 0x02;
const TYPE_COMMAND = 0x03;
const TYPE_RESPONSE = 0x04;
const TYPE_ACK = 0x06;
const TYPE_ERROR = 0x07;
const TYPE_REGISTER = 0x10;
const TYPE_REGISTER_ACK = 0x11;
const TYPE_ADDRESS_CONFLICT = 0x12;
const TYPE_HEARTBEAT = 0x15;
const TYPE_NODE_INFO = 0x16;
const TYPE_NODE_CAPS = 0x17;

const MAX_PAYLOAD = 96;
const MAX_ENCODED = 128;

const BUS_IDLE_MS = 6;
const ACK_TIMEOUT_MS = 500;
const MAX_RETRIES = 4;

let sequence = 0;
let lastRxByte = Date.now();

let encodedBuffer = [];
const pendingAcks = new Map();

let txQueue = Promise.resolve();
const deviceRegistry = new Map();
const OFFLINE_AFTER_MS = 3000;
const diagnostics = { sentFrames: 0, receivedFrames: 0, ackReceived: 0, retransmissions: 0, crcErrors: 0, cobsErrors: 0, lostMessages: 0, duplicateMessages: 0, ackRttSumMs: 0, ackRttSamples: 0, busBusyMs: 0 };
const nodeStats = new Map();
const rxSequences = new Map();
const statsFor = node => { if (!nodeStats.has(node)) nodeStats.set(node, { node, sentFrames: 0, receivedFrames: 0, ackReceived: 0, retransmissions: 0, crcErrors: 0, cobsErrors: 0, lostMessages: 0, duplicateMessages: 0, ackRttSumMs: 0, ackRttSamples: 0 }); return nodeStats.get(node); };
const splitList = value => value ? value.split(',') : [];

// ------------------------------------------------------------
// HELPERS
// ------------------------------------------------------------

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// ------------------------------------------------------------
// SERIAL
// ------------------------------------------------------------

const port = new SerialPort({
  path: PORT_PATH,
  baudRate: BAUD_RATE,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  autoOpen: true
});

// ------------------------------------------------------------
// CRC16 MODBUS
// ------------------------------------------------------------

function crc16(data) {
  let crc = 0xFFFF;

  for (const byte of data) {
    crc ^= byte;

    for (let i = 0; i < 8; i++) {
      if (crc & 1) {
        crc = (crc >>> 1) ^ 0xA001;
      } else {
        crc >>>= 1;
      }
    }
  }

  return crc & 0xFFFF;
}

// ------------------------------------------------------------
// COBS
// ------------------------------------------------------------

function cobsEncode(input) {
  const output = Buffer.alloc(input.length + 2);

  let readIndex = 0;
  let writeIndex = 1;
  let codeIndex = 0;
  let code = 1;

  while (readIndex < input.length) {
    if (input[readIndex] === 0) {
      output[codeIndex] = code;
      code = 1;
      codeIndex = writeIndex++;
      readIndex++;
    } else {
      output[writeIndex++] = input[readIndex++];
      code++;

      if (code === 0xFF) {
        output[codeIndex] = code;
        code = 1;
        codeIndex = writeIndex++;
      }
    }
  }

  output[codeIndex] = code;
  return output.subarray(0, writeIndex);
}

function cobsDecode(input) {
  const output = [];

  let readIndex = 0;

  while (readIndex < input.length) {
    const code = input[readIndex++];

    if (code === 0) {
      throw new Error('Invalid COBS frame');
    }

    for (let i = 1; i < code; i++) {
      if (readIndex >= input.length) {
        throw new Error('Incomplete COBS frame');
      }

      output.push(input[readIndex++]);
    }

    if (code !== 0xFF && readIndex < input.length) {
      output.push(0);
    }
  }

  return Buffer.from(output);
}

// ------------------------------------------------------------
// BUS ACCESS
// ------------------------------------------------------------

async function waitForFreeBus() {
  while (true) {
    if (Date.now() - lastRxByte >= BUS_IDLE_MS) {
      await sleep(randomInt(1, 30));

      if (Date.now() - lastRxByte >= BUS_IDLE_MS) {
        return;
      }
    }

    await sleep(1);
  }
}

// ------------------------------------------------------------
// PHYSICAL TRANSMISSION
// ------------------------------------------------------------

async function transmit(encoded) {
  const operation = txQueue.then(async () => {
    await waitForFreeBus();

    try {
      const startedAt = Date.now();
      setTransmit(true);
      await sleep(1);

      const packet = Buffer.concat([
        encoded,
        Buffer.from([0x00])
      ]);

      diagnostics.sentFrames++; diagnostics.busBusyMs += Date.now() - startedAt;

      await new Promise((resolve, reject) => {
        port.write(packet, error => {
          if (error) return reject(error);

          port.drain(drainError => {
            if (drainError) return reject(drainError);
            resolve();
          });
        });
      });

      await sleep(1);
    } finally {
      setTransmit(false);
    }
  });

  txQueue = operation.catch(error => {
    console.error('TX error:', error.message);
  });

  return operation;
}

// ------------------------------------------------------------
// FRAME BUILDING
// ------------------------------------------------------------

function buildFrame(destination, type, seq, payload = Buffer.alloc(0)) {
  if (payload.length > MAX_PAYLOAD) {
    throw new Error('Payload too large');
  }

  const raw = Buffer.alloc(9 + payload.length);

  raw[0] = 1;
  raw[1] = MASTER_ID;
  raw[2] = destination;
  raw[3] = type;
  raw[4] = seq;
  raw.writeUInt16LE(payload.length, 5);

  payload.copy(raw, 7);

  const crc = crc16(raw.subarray(0, 7 + payload.length));

  raw.writeUInt16LE(crc, 7 + payload.length);

  return cobsEncode(raw);
}

// ------------------------------------------------------------
// SEND MESSAGE
// ------------------------------------------------------------

async function sendMessage(destination, type, payload, requireAck = true) {
  const seq = sequence++ & 0xFF;
  const encoded = buildFrame(destination, type, seq, payload);

  if (!requireAck) {
    await transmit(encoded);
    return true;
  }

  const ackKey = `${destination}:${seq}`;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (attempt > 0) { diagnostics.retransmissions++; statsFor(destination).retransmissions++; }
    let resolveAck;
    let acknowledged = false;
    let timer;

    const ackPromise = new Promise(resolve => {
      resolveAck = () => {
        if (acknowledged) return;
        acknowledged = true;
        clearTimeout(timer);
        pendingAcks.delete(ackKey);
        resolve(true);
      };
    });

    pendingAcks.set(ackKey, resolveAck);

    const sentAt = Date.now();
    statsFor(destination).sentFrames++;
    await transmit(encoded);

    if (!acknowledged) {
      const timeoutPromise = new Promise(resolve => {
        timer = setTimeout(() => {
          pendingAcks.delete(ackKey);
          resolve(false);
        }, ACK_TIMEOUT_MS);
      });

      const result = await Promise.race([ackPromise, timeoutPromise]);

      if (result) {
        const rtt = Date.now() - sentAt; diagnostics.ackReceived++; diagnostics.ackRttSumMs += rtt; diagnostics.ackRttSamples++; statsFor(destination).ackReceived++; statsFor(destination).ackRttSumMs += rtt; statsFor(destination).ackRttSamples++;
        console.log(`ACK from Node ${destination}, seq=${seq}`);
        return true;
      }
    } else {
      const rtt = Date.now() - sentAt; diagnostics.ackReceived++; diagnostics.ackRttSumMs += rtt; diagnostics.ackRttSamples++; statsFor(destination).ackReceived++; statsFor(destination).ackRttSumMs += rtt; statsFor(destination).ackRttSamples++;
      console.log(`ACK from Node ${destination}, seq=${seq}`);
      return true;
    }

    console.log(`ACK timeout, retry ${attempt + 1}`);
    await sleep(randomInt(10, 50));
  }

  console.log(`Node ${destination}: transmission failed`);
  return false;
}

// ------------------------------------------------------------
// ACK
// ------------------------------------------------------------

async function sendAck(destination, acknowledgedSequence) {
    console.log(`ACK TX -> NODE: ${destination}, SEQ: ${acknowledgedSequence}`);
  const encoded = buildFrame(
    destination,
    TYPE_ACK,
    acknowledgedSequence
  );

  await transmit(encoded);
}

// ------------------------------------------------------------
// FRAME PROCESSING
// ------------------------------------------------------------

async function handleFrame(raw) {
  if (raw.length < 9) return;

  const version = raw[0];
  const source = raw[1];
  const destination = raw[2];
  const type = raw[3];
  const seq = raw[4];
  const length = raw.readUInt16LE(5);

  if (version !== 1) return;
  if (destination !== MASTER_ID && destination !== 0xFF) return;
  if (length > MAX_PAYLOAD) return;
  if (raw.length !== 9 + length) return;


  const receivedCrc = raw.readUInt16LE(7 + length);
  const calculatedCrc = crc16(raw.subarray(0, 7 + length));

  if (receivedCrc !== calculatedCrc) {
    diagnostics.crcErrors++; statsFor(source).crcErrors++;
    console.log('CRC ERROR');
    return;
  }

  const payload = raw.subarray(7, 7 + length);
  diagnostics.receivedFrames++; statsFor(source).receivedFrames++;
  // ACK reuses the acknowledged DATA sequence; do not include ACKs in DATA loss tracking.
  if (type !== TYPE_ACK) {
    const sequenceKey = `${source}`;
    const previous = rxSequences.get(sequenceKey);
    if (previous !== undefined) {
      const delta = (seq - previous + 256) & 0xFF;
      if (delta === 0) { diagnostics.duplicateMessages++; statsFor(source).duplicateMessages++; }
      else if (delta > 1 && delta < 128) { diagnostics.lostMessages += delta - 1; statsFor(source).lostMessages += delta - 1; }
    }
    rxSequences.set(sequenceKey, seq);
  }

  if (type === TYPE_HELLO) {
    const fields = Object.fromEntries(payload.toString('utf8').split(';').map(item => item.split('=')));
    const old = deviceRegistry.get(fields.uid);
    const conflict = [...deviceRegistry.values()].find(device => device.address === source && device.uid !== fields.uid);
    if (conflict) {
      console.error(`ADDRESS_CONFLICT address=${source} existing=${conflict.uid} received=${fields.uid}`);
      return;
    }
    deviceRegistry.set(fields.uid, { ...fields, address: source, lastSeen: new Date().toISOString() });
    console.log('REGISTERED', deviceRegistry.get(fields.uid));
  }

  if (type === TYPE_HEARTBEAT) {
    const fields = Object.fromEntries(payload.toString('utf8').split(';').map(item => item.split('=')));
    const entry = [...deviceRegistry.values()].find(device => device.address === source || device.uid === fields.uid);
    if (entry) {
      entry.lastSeen = new Date().toISOString();
      entry.lastSeenMs = Date.now();
      entry.online = true;
      entry.uptime = fields.uptime;
    }
    return;
  }

  if (type === TYPE_NODE_INFO) {
    const fields = Object.fromEntries(payload.toString('utf8').split(';').map(item => item.split('=')));
    const existing = deviceRegistry.get(fields.uid) || {};
    deviceRegistry.set(fields.uid, {
      ...existing, ...fields, address: source, online: true,
      commands: existing.commands || [], devices: existing.devices || [],
      lastSeen: new Date().toISOString(), lastSeenMs: Date.now()
    });
    console.log('NODE_INFO', deviceRegistry.get(fields.uid));
    return;
  }

  if (type === TYPE_NODE_CAPS) {
    const fields = Object.fromEntries(payload.toString('utf8').split(';').map(item => item.split('=')));
    const existing = deviceRegistry.get(fields.uid) || { uid: fields.uid, address: source };
    deviceRegistry.set(fields.uid, { ...existing, address: source, commands: splitList(fields.commands), devices: splitList(fields.devices), lastSeen: new Date().toISOString(), lastSeenMs: Date.now(), online: true });
    return;
  }

  if (type === TYPE_ACK) {
  if (destination !== MASTER_ID) return;
  if (length !== 0) return;

  const key = `${source}:${seq}`;
  const resolveAck = pendingAcks.get(key);

  if (resolveAck) {
    console.log(`ACK RECEIVED FROM NODE ${source}, SEQ ${seq}`);
    resolveAck();
  }

  return;
}

  console.log('');
  console.log('-------------------------------');
  console.log(`FROM NODE: ${source}`);
  console.log(`TYPE:      0x${type.toString(16)}`);
  console.log(`SEQ:       ${seq}`);
  console.log(`DATA:      ${payload.toString('utf8')}`);
  console.log('-------------------------------');

  if (destination === MASTER_ID) {
    console.log(`Sending ACK to NODE ${source}, SEQ ${seq}`);
    await sendAck(source, seq);
  }
}

// ------------------------------------------------------------
// SERIAL RECEIVE
// ------------------------------------------------------------

port.on('data', chunk => {
  for (const byte of chunk) {
    lastRxByte = Date.now();

    if (byte === 0) {
      if (encodedBuffer.length > 0) {
        try {
          const encoded = Buffer.from(encodedBuffer);
          const raw = cobsDecode(encoded);

          handleFrame(raw).catch(error => {
            console.error('RX handling error:', error.message);
          });
        } catch (error) {
          diagnostics.cobsErrors++; const node = encodedBuffer.length > 1 ? Number(encodedBuffer[1]) : 'unknown'; if (node !== 'unknown') statsFor(node).cobsErrors++;
          console.log('Invalid frame:', error.message);
        }

        encodedBuffer = [];
      }
    } else {
      if (encodedBuffer.length < MAX_ENCODED) {
        encodedBuffer.push(byte);
      } else {
        encodedBuffer = [];
      }
    }
  }
});

// ------------------------------------------------------------
// PORT EVENTS
// ------------------------------------------------------------

port.on('open', () => {
  setTransmit(false);

  console.log('MultiMax V4 Master started');
  console.log(`UART: ${PORT_PATH}`);
  console.log(`Baud: ${BAUD_RATE}`);
  console.log(`Master ID: ${MASTER_ID}`);
  console.log('Waiting for Nodes...');
});

port.on('error', error => {
  console.error('UART error:', error.message);
});

// ------------------------------------------------------------
// TERMINAL COMMANDS
// ------------------------------------------------------------

const terminal = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

setInterval(() => {
  const now = Date.now();
  for (const device of deviceRegistry.values()) {
    const last = device.lastSeenMs || Date.parse(device.lastSeen) || now;
    if (now - last > OFFLINE_AFTER_MS && device.online !== false) {
      device.online = false;
      console.log(`OFFLINE Node ${device.address} UID ${device.uid}`);
    }
  }
}, 1000).unref();

console.log('');
console.log('Commands:');
console.log('  cmd <nodeId> <message>');
console.log('  set-status <nodeId> <relay> ON|OFF');
console.log('  broadcast <message>');
console.log('  help');
console.log('');

terminal.on('line', async line => {
  const parts = line.trim().split(' ');
  const command = parts.shift();

  if (command === 'cmd') {
    const nodeId = Number(parts.shift());
    const message = parts.join(' ');

    if (!Number.isInteger(nodeId) || nodeId < 2 || nodeId > 32) {
      console.log('Invalid Node ID');
      return;
    }

    if (!message) {
      console.log('Missing message');
      return;
    }

    await sendMessage(
      nodeId,
      TYPE_COMMAND,
      Buffer.from(message, 'utf8'),
      true
    );
  }

  else if (command === 'set-status') {
    const nodeId = Number(parts.shift());
    const relay = Number(parts.shift());
    const state = String(parts.shift() || '').toUpperCase();
    if (!Number.isInteger(nodeId) || !Number.isInteger(relay) || !['ON', 'OFF'].includes(state)) {
      console.log('set-status <nodeId> <relay> ON|OFF');
      return;
    }
    await sendMessage(nodeId, TYPE_COMMAND, Buffer.from(`name=SET_STATUS;relay=${relay};state=${state}`, 'utf8'), true);
  }

  else if (command === 'broadcast') {
    const message = parts.join(' ');

    await sendMessage(
      0xFF,
      TYPE_COMMAND,
      Buffer.from(message, 'utf8'),
      false
    );
  }

  else if (command === 'help') {
    console.log('cmd <nodeId> <message>');
    console.log('broadcast <message>');
    console.log('list');
  }

  else if (command === 'list') {
    console.table([...deviceRegistry.values()].map(device => ({ ...device, online: device.online !== false })));
  }

  else if (command === 'info') {
    console.table([...deviceRegistry.values()].map(device => ({
      node: device.address, uid: device.uid, uptime: device.uptime,
      commands: Array.isArray(device.commands) ? device.commands.join(',') : device.commands,
      devices: Array.isArray(device.devices) ? device.devices.join(',') : device.devices,
      online: device.online !== false
    })));
  }

  else if (command === 'stats') {
    const avg = (sum, count) => count ? Math.round(sum / count) : 0;
    console.log({ sentFrames: diagnostics.sentFrames, receivedFrames: diagnostics.receivedFrames, ackReceived: diagnostics.ackReceived, retransmissions: diagnostics.retransmissions, crcErrors: diagnostics.crcErrors, cobsErrors: diagnostics.cobsErrors, lostMessages: diagnostics.lostMessages, duplicateMessages: diagnostics.duplicateMessages, avgAckRttMs: avg(diagnostics.ackRttSumMs, diagnostics.ackRttSamples), busUtilizationEstimate: `${Math.min(100, Math.round(diagnostics.busBusyMs / Math.max(1, process.uptime() * 1000) * 100))}%` });
    console.table([...nodeStats.values()].map(s => ({ node: s.node, sentFrames: s.sentFrames, receivedFrames: s.receivedFrames, ackReceived: s.ackReceived, retransmissions: s.retransmissions, crcErrors: s.crcErrors, cobsErrors: s.cobsErrors, lostMessages: s.lostMessages, duplicateMessages: s.duplicateMessages, avgAckRttMs: avg(s.ackRttSumMs, s.ackRttSamples) })));
  }

  else if (command) {
    console.log('Unknown command. Type help.');
  }
});
