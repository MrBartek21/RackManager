
'use strict';

const { SerialPort } = require('serialport');
const { RIO } = require('rpi-io');
const { performance } = require('node:perf_hooks');

const UART_PATH = '/dev/serial0';
const BAUD_RATE = 9600;
const RS485_DE_GPIO = 18;

const PING_INTERVAL = 2000;
const RESPONSE_TIMEOUT = 1000;
const MAX_RETRIES = 2;
const RETRY_DELAY = 100;
const STATS_INTERVAL = 10000;

const direction = new RIO(RS485_DE_GPIO, 'output', {
  value: 0,
});

const port = new SerialPort({
  path: UART_PATH,
  baudRate: BAUD_RATE,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
});

let buffer = '';
let state = 'IDLE';

let sequence = 0;
let activeTransaction = null;

let timeout = null;
let retryTimer = null;
let interval = null;
let statsInterval = null;

let closing = false;

const stats = {
  requestCount: 0,
  txCount: 0,
  rxCount: 0,
  successCount: 0,
  timeoutCount: 0,
  failedCount: 0,
  txErrorCount: 0,
  invalidCount: 0,
  retryCount: 0,

  minResponseTime: null,
  maxResponseTime: null,
  totalResponseTime: 0,
};

function sendRS485(message, callback) {
  if (!port.isOpen || closing) {
    callback(new Error('UART unavailable'));
    return;
  }

  direction.write(1);

  setTimeout(() => {
    if (closing || !port.isOpen) {
      direction.write(0);
      callback(new Error('UART unavailable'));
      return;
    }

    port.write(`${message}\r\n`, (err) => {
      if (err) {
        direction.write(0);
        callback(err);
        return;
      }

      port.drain((drainError) => {
        direction.write(0);

        if (drainError) {
          callback(drainError);
          return;
        }

        console.log('[TX]', message);

        callback(null);
      });
    });
  }, 2);
}

function sendPing() {
  if (state !== 'IDLE' || !port.isOpen || closing) {
    return;
  }

  sequence = (sequence + 1) >>> 0;

  activeTransaction = {
    sequence,
    attempts: 0,
    startTime: performance.now(),
  };

  stats.requestCount++;

  transmitAttempt();
}

function transmitAttempt() {
  if (!activeTransaction || closing) return;

  const transaction = activeTransaction;

  transaction.attempts++;

  stats.txCount++;

  state = 'SENDING';

  const message = `PING:${transaction.sequence}`;

  sendRS485(message, (err) => {
    if (activeTransaction !== transaction || closing) return;

    if (err) {
      stats.txErrorCount++;

      console.error('[TX ERROR]', err.message);

      scheduleRetry('TX ERROR');
      return;
    }

    state = 'WAIT_PONG';

    timeout = setTimeout(() => {
      if (
        activeTransaction === transaction &&
        state === 'WAIT_PONG'
      ) {
        timeout = null;

        console.log(
          `[ERROR] PONG TIMEOUT | SEQ: ${transaction.sequence}`
        );

        scheduleRetry('TIMEOUT');
      }
    }, RESPONSE_TIMEOUT);
  });
}

function scheduleRetry(reason) {
  if (!activeTransaction || closing) return;

  clearTimeout(timeout);
  timeout = null;

  const transaction = activeTransaction;

  if (transaction.attempts > MAX_RETRIES) {
    stats.failedCount++;

    if (reason === 'TIMEOUT') {
      stats.timeoutCount++;
    }

    console.log(
      `[ERROR] TRANSACTION FAILED | SEQ: ${transaction.sequence}`
    );

    activeTransaction = null;
    state = 'IDLE';

    return;
  }

  stats.retryCount++;

  const retryNumber = transaction.attempts;

  console.log(
    `[RETRY] ${retryNumber}/${MAX_RETRIES} | SEQ: ${transaction.sequence} | REASON: ${reason}`
  );

  state = 'RETRY_WAIT';

  retryTimer = setTimeout(() => {
    retryTimer = null;

    if (activeTransaction === transaction) {
      transmitAttempt();
    }
  }, RETRY_DELAY);
}

function handlePong(message) {
  const match = message.match(/^PONG:(\d+)$/);

  if (!match) {
    stats.invalidCount++;
    console.log('[WARN] INVALID MESSAGE');
    return;
  }

  stats.rxCount++;

  const receivedSequence = Number(match[1]);

  if (
    !activeTransaction ||
    !['WAIT_PONG', 'RETRY_WAIT'].includes(state)
  ) {
    stats.invalidCount++;
    console.log('[WARN] UNEXPECTED PONG');
    return;
  }

  if (receivedSequence !== activeTransaction.sequence) {
    stats.invalidCount++;

    console.log(
      `[WARN] WRONG SEQUENCE | EXPECTED: ${activeTransaction.sequence} | RECEIVED: ${receivedSequence}`
    );

    return;
  }

  clearTimeout(timeout);
  clearTimeout(retryTimer);

  timeout = null;
  retryTimer = null;

  const responseTime =
    performance.now() - activeTransaction.startTime;

  stats.successCount++;
  stats.totalResponseTime += responseTime;

  if (
    stats.minResponseTime === null ||
    responseTime < stats.minResponseTime
  ) {
    stats.minResponseTime = responseTime;
  }

  if (
    stats.maxResponseTime === null ||
    responseTime > stats.maxResponseTime
  ) {
    stats.maxResponseTime = responseTime;
  }

  console.log(
    `[OK] RESPONSE | SEQ: ${receivedSequence} | TIME: ${responseTime.toFixed(2)} ms`
  );

  if (activeTransaction.attempts > 1) {
    console.log(
      `[INFO] RESPONSE RECEIVED AFTER ${activeTransaction.attempts} ATTEMPTS`
    );
  }

  activeTransaction = null;
  state = 'IDLE';
}

function printStats() {
  const averageResponseTime = stats.successCount > 0
    ? stats.totalResponseTime / stats.successCount
    : 0;

  const successRate = stats.requestCount > 0
    ? (stats.successCount / stats.requestCount) * 100
    : 0;

  console.log('\n========== MULTIMAX V4 STATS ==========');

  console.log('REQUESTS:', stats.requestCount);
  console.log('TX FRAMES:', stats.txCount);
  console.log('RX PONG:', stats.rxCount);
  console.log('SUCCESS:', stats.successCount);
  console.log('FAILED:', stats.failedCount);
  console.log('TIMEOUT:', stats.timeoutCount);
  console.log('TX ERRORS:', stats.txErrorCount);
  console.log('INVALID:', stats.invalidCount);
  console.log('RETRIES:', stats.retryCount);

  console.log('SUCCESS RATE:', successRate.toFixed(2) + '%');

  console.log(
    'MIN RESPONSE:',
    stats.minResponseTime !== null
      ? stats.minResponseTime.toFixed(2) + ' ms'
      : 'N/A'
  );

  console.log(
    'MAX RESPONSE:',
    stats.maxResponseTime !== null
      ? stats.maxResponseTime.toFixed(2) + ' ms'
      : 'N/A'
  );

  console.log(
    'AVG RESPONSE:',
    averageResponseTime.toFixed(2) + ' ms'
  );

  console.log('=======================================\n');
}

port.on('open', () => {
  direction.write(0);

  console.log('[INFO] MultiMax V4 TEST READY');
  console.log('[INFO] UART:', UART_PATH);
  console.log('[INFO] Baudrate:', BAUD_RATE);
  console.log('[INFO] MAX RETRIES:', MAX_RETRIES);

  interval = setInterval(sendPing, PING_INTERVAL);
  statsInterval = setInterval(printStats, STATS_INTERVAL);

  sendPing();
});

port.on('data', (data) => {
  buffer += data.toString('utf8');

  let newline;

  while ((newline = buffer.indexOf('\n')) !== -1) {
    const message = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);

    if (!message) continue;

    console.log('[RX]', message);

    handlePong(message);
  }

  if (buffer.length > 128) {
    buffer = '';
    stats.invalidCount++;
    console.log('[WARN] RX BUFFER OVERFLOW');
  }
});

port.on('error', (err) => {
  console.error('[UART ERROR]', err.message);
});

function shutdown() {
  if (closing) return;

  closing = true;

  clearInterval(interval);
  clearInterval(statsInterval);
  clearTimeout(timeout);
  clearTimeout(retryTimer);

  direction.write(0);

  printStats();

  if (port.isOpen) {
    port.close(() => {
      direction.close();
      process.exit(0);
    });
  } else {
    direction.close();
    process.exit(0);
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
