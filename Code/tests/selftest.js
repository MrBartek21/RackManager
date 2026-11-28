'use strict';

const { SerialPort } = require('serialport');
const { RIO } = require('rpi-io');
const { execFileSync } = require('node:child_process');

const UART = '/dev/serial0';
const BAUD = 9600;

const TX_PIN = 14;
const RX_PIN = 15;
const DE_PIN = 18;

const MASTER_ID = 0;
const NANO_ID = 1;

const TEST_INTERVAL = 2000;

let port;
let gpio;
let rxBuffer = '';
let counter = 0;
let waitingForPong = false;
let pongTimer = null;
let busy = false;

function log(type, message) {
    console.log(
        `[${new Date().toISOString()}] [${type}] ${message}`
    );
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Odczyt konfiguracji i poziomu GPIO przez pinctrl
function inspectPin(pin) {
    try {
        const result = execFileSync(
            'pinctrl',
            ['get', String(pin)],
            { encoding: 'utf8' }
        );

        log('PIN', `GPIO${pin}: ${result.trim()}`);
        return result;
    } catch (err) {
        log('ERROR', `Nie można odczytać GPIO${pin}: ${err.message}`);
        return null;
    }
}

// GPIO18
async function testDirectionPin() {
    log('SELFTEST', 'TEST GPIO18');

    gpio.write(0);
    await delay(300);

    const low = inspectPin(DE_PIN);

    gpio.write(1);
    await delay(300);

    const high = inspectPin(DE_PIN);

    gpio.write(0);
    await delay(300);

    const restored = inspectPin(DE_PIN);

    log('SELFTEST', 'GPIO18 przywrócony do LOW');

    return Boolean(low && high && restored);
}

// Kontrola linii UART bez zmiany ich trybu
function inspectUARTPins() {
    log('SELFTEST', 'ODCZYT LINII UART');

    inspectPin(TX_PIN);
    inspectPin(RX_PIN);

    log(
        'INFO',
        'GPIO14 i GPIO15 pozostają w trybie UART. Nie wymuszam na nich stanów logicznych.'
    );
}

function setReceive() {
    gpio.write(0);
}

function setTransmit() {
    gpio.write(1);
}

function checksum(payload) {
    let crc = 0;

    for (const byte of Buffer.from(payload, 'utf8')) {
        crc ^= byte;
    }

    return crc;
}

function buildFrame(receiver, cmd, data) {
    const payload = `${MASTER_ID}|${receiver}|${cmd}|${data}`;
    const crc = checksum(payload);

    return `${payload}|${crc.toString(16).toUpperCase()}\n`;
}

function parseFrame(frame) {
    const parts = frame.split('|');

    if (parts.length !== 5) {
        return null;
    }

    const [sender, receiver, cmd, data, crcText] = parts;

    if (!/^\d+$/.test(sender) || !/^\d+$/.test(receiver)) {
        return null;
    }

    if (!/^[0-9a-fA-F]{1,2}$/.test(crcText)) {
        return null;
    }

    const payload = `${sender}|${receiver}|${cmd}|${data}`;

    if (checksum(payload) !== parseInt(crcText, 16)) {
        log('ERROR', `Nieprawidłowe CRC: ${frame}`);
        return null;
    }

    return {
        sender: Number(sender),
        receiver: Number(receiver),
        cmd,
        data
    };
}

async function sendFrame(receiver, cmd, data) {
    const frame = buildFrame(receiver, cmd, data);
    const bytes = Buffer.from(frame, 'utf8');

    log('TX', `Wysyłam: ${frame.trim()}`);
    log('TX', `HEX: ${bytes.toString('hex').toUpperCase()}`);

    try {
        setTransmit();
        await delay(2);

        await new Promise((resolve, reject) => {
            port.write(bytes, err => {
                if (err) reject(err);
                else resolve();
            });
        });

        await new Promise((resolve, reject) => {
            port.drain(err => {
                if (err) reject(err);
                else resolve();
            });
        });

        log('TX', 'Transmisja zakończona');
    } finally {
        setReceive();
    }
}

function handleData(data) {
    log('RX', `Odebrano ${data.length} bajtów`);
    log('RX', `HEX: ${data.toString('hex').toUpperCase()}`);
    log('RX', `ASCII: ${JSON.stringify(data.toString('utf8'))}`);

    rxBuffer += data.toString('utf8');

    let index;

    while ((index = rxBuffer.indexOf('\n')) !== -1) {
        const frame = rxBuffer.slice(0, index).replace(/\r$/, '');
        rxBuffer = rxBuffer.slice(index + 1);

        log('RX', `RAMKA: ${frame}`);

        const result = parseFrame(frame);

        if (!result) {
            log('ERROR', 'Odrzucono ramkę');
            continue;
        }

        log(
            'FRAME',
            `SENDER=${result.sender} RECEIVER=${result.receiver} CMD=${result.cmd} DATA=${result.data}`
        );

        if (
            result.sender === NANO_ID &&
            result.receiver === MASTER_ID &&
            result.cmd === 'PONG'
        ) {
            if (pongTimer) {
                clearTimeout(pongTimer);
                pongTimer = null;
            }

            waitingForPong = false;

            log('SUCCESS', 'DWUKIERUNKOWA KOMUNIKACJA DZIAŁA');
        }
    }

    if (rxBuffer.length > 500) {
        log('ERROR', 'Przepełnienie bufora RX');
        rxBuffer = '';
    }
}

async function communicationTest() {
    if (busy) return;
    busy = true;

    try {
        if (waitingForPong) {
            log('ERROR', 'TIMEOUT - BRAK ODPOWIEDZI NANO');
            waitingForPong = false;

            if (pongTimer) {
                clearTimeout(pongTimer);
                pongTimer = null;
            }
        }

        counter++;

        waitingForPong = true;

        await sendFrame(
            NANO_ID,
            'PING',
            String(counter)
        );

        pongTimer = setTimeout(() => {
            if (waitingForPong) {
                log('ERROR', `BRAK PONG dla PING ${counter}`);
                waitingForPong = false;
            }
        }, 1200);

    } catch (err) {
        waitingForPong = false;
        log('ERROR', `Błąd transmisji: ${err.message}`);
    } finally {
        busy = false;
    }
}

async function main() {
    log('INFO', '======================================');
    log('INFO', 'RASPBERRY PI RS485 SELF TEST');
    log('INFO', '======================================');

    // GPIO18
    gpio = new RIO(DE_PIN, 'output', { value: 0 });

    setReceive();

    // Sprawdzenie pinów UART
    inspectUARTPins();

    // Test przełączania GPIO18
    await testDirectionPin();

    // Przywrócenie odbioru
    setReceive();

    // UART
    port = new SerialPort({
        path: UART,
        baudRate: BAUD,
        dataBits: 8,
        parity: 'none',
        stopBits: 1,
        autoOpen: false
    });

    port.on('data', handleData);

    port.on('error', err => {
        log('ERROR', `UART: ${err.message}`);
    });

    port.on('close', () => {
        log('ERROR', 'UART ZAMKNIĘTY');
    });

    await new Promise((resolve, reject) => {
        port.open(err => {
            if (err) reject(err);
            else resolve();
        });
    });

    log('SUCCESS', 'UART OTWARTY');

    setReceive();

    log('INFO', 'Rozpoczynam cykliczny test PING/PONG');

    // Pierwszy PING
    await communicationTest();

    // Następne PING
    setInterval(communicationTest, TEST_INTERVAL);
}

async function shutdown() {
    log('INFO', 'Zamykanie testu');

    if (pongTimer) clearTimeout(pongTimer);

    try {
        if (gpio) {
            gpio.write(0);
        }

        if (port?.isOpen) {
            await new Promise(resolve => port.close(resolve));
        }

        gpio?.close();
    } catch (err) {
        log('ERROR', err.message);
    }

    process.exit(0);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

main().catch(err => {
    log('FATAL', err.stack || err.message);
    shutdown();
});