
const { RIO, sleep } = require('rpi-io');

const PINS = [16, 27];
const TEST_DELAY = 1500;
const BRIGHTNESS = 7;

let gpio = {};
let running = true;

const sleepMs = ms => sleep(ms);

const SEGMENTS = [
    0x06, // 1
    0x4F, // 3
    0x66, // 4
    0x5B  // 2
];

function log(message) {
    console.log(`[AUTOTEST] ${message}`);
}

function closePins() {
    for (const pin of PINS) {
        try {
            gpio[pin]?.close();
        } catch {}
    }
    gpio = {};
}

function openPins(clkPin, dioPin) {
    closePins();

    gpio[clkPin] = new RIO(clkPin, 'output', { value: 1 });
    gpio[dioPin] = new RIO(dioPin, 'output', { value: 1 });

    return {
        clk: gpio[clkPin],
        dio: gpio[dioPin]
    };
}

function delay() {
    sleep(0.01);
}

function writeBit(clk, dio, bit, inverted = false) {
    const value = inverted ? 1 - bit : bit;

    clk.write(0);
    dio.write(value);
    delay();
    clk.write(1);
    delay();
}

function start(clk, dio, inverted = false) {
    clk.write(1);
    dio.write(inverted ? 0 : 1);
    delay();
    dio.write(inverted ? 1 : 0);
    delay();
    clk.write(0);
}

function stop(clk, dio, inverted = false) {
    clk.write(0);
    dio.write(inverted ? 1 : 0);
    delay();
    clk.write(1);
    delay();
    dio.write(inverted ? 0 : 1);
    delay();
}

function writeByte(clk, dio, value, inverted = false, reverse = false) {
    for (let i = 0; i < 8; i++) {
        const bit = reverse
            ? (value >> (7 - i)) & 1
            : (value >> i) & 1;

        writeBit(clk, dio, bit, inverted);
    }

    // ACK: zwolnienie magistrali, bez odczytu.
    clk.write(0);
    dio.write(inverted ? 0 : 1);
    delay();
    clk.write(1);
    delay();
    clk.write(0);
}

function command(clk, dio, value, options) {
    start(clk, dio, options.inverted);
    writeByte(clk, dio, value, options.inverted, options.reverse);
    stop(clk, dio, options.inverted);
}

function displayTest(clk, dio, options) {
    const data = options.reverseDigits
        ? [...SEGMENTS].reverse()
        : SEGMENTS;

    command(clk, dio, 0x40, options);

    start(clk, dio, options.inverted);
    writeByte(clk, dio, options.address, options.inverted, options.reverse);

    for (const byte of data) {
        writeByte(clk, dio, byte, options.inverted, options.reverse);
    }

    stop(clk, dio, options.inverted);

    command(clk, dio, 0x88 | BRIGHTNESS, options);
}

const tests = [];

for (const clkPin of PINS) {
    for (const inverted of [false, true]) {
        for (const reverse of [false, true]) {
            for (const reverseDigits of [false, true]) {
                for (const address of [0xC0, 0xC1]) {
                    tests.push({
                        clkPin,
                        dioPin: PINS.find(p => p !== clkPin),
                        inverted,
                        reverse,
                        reverseDigits,
                        address
                    });
                }
            }
        }
    }
}

function describe(t) {
    return [
        `CLK=GPIO${t.clkPin}`,
        `DIO=GPIO${t.dioPin}`,
        `inverted=${t.inverted}`,
        `bitOrder=${t.reverse ? 'MSB' : 'LSB'}`,
        `digitsReversed=${t.reverseDigits}`,
        `address=0x${t.address.toString(16)}`
    ].join(' | ');
}

async function main() {
    log(`Rozpoczynam ${tests.length} wariantów testowych.`);
    log('Każdy wariant pozostanie na ekranie przez 1,5 sekundy.');

    for (let i = 0; i < tests.length && running; i++) {
        const t = tests[i];

        try {
            const { clk, dio } = openPins(t.clkPin, t.dioPin);

            log(`TEST ${i + 1}/${tests.length}: ${describe(t)}`);

            displayTest(clk, dio, t);

            sleepMs(TEST_DELAY);
        } catch (error) {
            log(`BŁĄD: ${error.message}`);
            closePins();
        }
    }

    closePins();

    if (running) {
        log('Zakończono wszystkie testy.');
        log('Nie wykryto automatycznie, który wariant wyświetlił cyfry.');
    }
}

process.on('SIGINT', () => {
    running = false;
    closePins();
    log('Przerwano testowanie.');
    process.exit(0);
});

main().catch(error => {
    console.error(error);
    closePins();
    process.exit(1);
});
