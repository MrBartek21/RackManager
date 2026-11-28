
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const spi = require('spi-device');
const { setTimeout: delay } = require('node:timers/promises');


const config = require('../config');
const relayManager = require('../managers/relayManager');


const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);




// --------------------------------------------------
// DS18B20 — temperatura zewnętrzna
// --------------------------------------------------
let externalTemperature = null;
let readingExternal = false;

async function readExternalTemperature() {
  const base = '/sys/bus/w1/devices';

  try {
    const device = fs.readdirSync(base)
      .find((name) => name.startsWith('28-'));

    if (!device) return null;

    const file = path.join(base, device, 'w1_slave');

    for (let attempt = 0; attempt < 3; attempt++) {
      const content = fs.readFileSync(file, 'utf8');
      const match = content.match(/t=(-?\d+)/);

      if (content.includes('YES') && match) {
        const raw = Number(match[1]);

        if (Number.isFinite(raw)) {
          return Number((raw / 1000).toFixed(1));
        }
      }

      if (attempt < 2) await delay(250);
    }

    return null;
  } catch (error) {
    console.error('DS18B20:', error.message);
    return null;
  }
}

function updateExternalTemperature() {
  if (readingExternal) return;

  readingExternal = true;

  readExternalTemperature()
    .then((value) => {
      if (value !== null) externalTemperature = value;
    })
    .catch((error) => console.error(error.message))
    .finally(() => {
      readingExternal = false;
    });
}




// --------------------------------------------------
// MCP3008 — SPI0, CE0
// --------------------------------------------------

const ADC_VREF = 3.3;
const ADC_MAX = 1023;

// Dzielnik napięcia: 5 kΩ od mierzonego napięcia
// do CH3 oraz 1 kΩ od CH3 do GND.
const VOLTAGE_DIVIDER_FACTOR = (5000 + 1000) / 1000;


let adc = null;
let adcReading = false;

let adcValues = {
  raw: {},
  voltage: {},
  intTemp1: null,
  intTemp2: null,
  current: null,
  supplyVoltage: null,
};




function readAdcChannel(channel) {
  return new Promise((resolve, reject) => {
    if (!adc) {
      return reject(new Error('Urządzenie SPI nie jest otwarte'));
    }

    const tx = Buffer.from([
      0x01,
      (0x08 | channel) << 4,
      0x00,
    ]);

    const rx = Buffer.alloc(3);

    adc.transfer([{
      sendBuffer: tx,
      receiveBuffer: rx,
      byteLength: 3,
      speedHz: 100000,
    }], (error) => {
      if (error) return reject(error);

      resolve(((rx[1] & 0x03) << 8) | rx[2]);
    });
  });
}

async function updateAdcValues() {
  if(!adc || adcReading) return;
  adcReading = true;

  try{
    const raw = {};
    for(const channel of [0, 1, 2, 3]){
      raw[`ch${channel}`] = await readAdcChannel(channel);
    }

    const voltage = {};
    for(const [key, value] of Object.entries(raw)){
      voltage[key] = value * ADC_VREF / ADC_MAX;
    }

    adcValues = {
      raw,
      voltage,
      intTemp1: convertIntTemp1(voltage.ch1),
      intTemp2: convertIntTemp2(voltage.ch2),
      current: convertCurrent(voltage.ch0),
      supplyVoltage: voltage.ch3 * VOLTAGE_DIVIDER_FACTOR,
    };

  }catch(error){
    console.error('[ADC] Błąd odczytu:', error.stack || error.message);
  }finally{
    adcReading = false;
  }
}

function initAdc() {
  try{

    const device = spi.openSync(0, 0);

    if (!device || typeof device.transfer !== 'function') {
      throw new Error('Nieprawidłowy obiekt SPI');
    }

    adc = device;

    updateAdcValues();
    setInterval(updateAdcValues, 2000);
  }catch (error){
    console.error('[ADC INIT] Błąd:', error.stack || error.message);
  }
}




const ACS_CONFIG = {
  zeroVoltage: 2.48,
  sensitivity: 0.066, // V/A — ACS712 30 A
};

function convertCurrent(voltage) {
  if (!Number.isFinite(voltage)) return null;

  const current = (voltage - ACS_CONFIG.zeroVoltage) / ACS_CONFIG.sensitivity;

  return Number(current.toFixed(2));
}




const THERMISTOR_CONFIG = {
  fixedResistance: 220,

  ptc: {
    referenceResistance: 2741,
    referenceTemperature: 24,
    resistancePerDegree: 12.7,
  },

  ntc: {
    referenceTemperature: 24,
    referenceResistance: 8116,
    beta: 3950,
  },
};

function calculateResistance(voltage) {
  if (
    !Number.isFinite(voltage) ||
    voltage <= 0 ||
    voltage >= ADC_VREF
  ) {
    return null;
  }

  return (THERMISTOR_CONFIG.fixedResistance * voltage / (ADC_VREF - voltage));
}

function convertPtcTemperature(voltage) {
  const resistance = calculateResistance(voltage);

  if (resistance === null) return null;

  const temperature =
    THERMISTOR_CONFIG.ptc.referenceTemperature +
    (resistance - THERMISTOR_CONFIG.ptc.referenceResistance) /
    THERMISTOR_CONFIG.ptc.resistancePerDegree;

  return Number(temperature.toFixed(1));
}

function convertNtcTemperature(voltage) {
  if (
    !Number.isFinite(voltage) ||
    voltage <= 0 ||
    voltage >= ADC_VREF
  ) {
    return null;
  }

  const resistance =
    THERMISTOR_CONFIG.fixedResistance *
    voltage / (ADC_VREF - voltage);

  const t0 = THERMISTOR_CONFIG.ntc.referenceTemperature + 273.15;

  const inverseTemperature =
    1 / t0 +
    Math.log(resistance / THERMISTOR_CONFIG.ntc.referenceResistance) /
    THERMISTOR_CONFIG.ntc.beta;

  const temperature =
    1 / inverseTemperature - 273.15;

  return Number.isFinite(temperature)
    ? Number(temperature.toFixed(1))
    : null;
}

const convertIntTemp1 = convertPtcTemperature;
const convertIntTemp2 = convertNtcTemperature;






// --------------------------------------------------
// Ostatnia temperatura zewnętrzna
// --------------------------------------------------

updateExternalTemperature();
setInterval(updateExternalTemperature, 2000);




async function readGpio(pin) {
  try {
    const { stdout } = await execFileAsync(
      'gpioget',
      ['-c', '/dev/gpiochip0', String(pin)]
    );

    const output = stdout.trim();

    if (output === '0' || output === '1') {
      if(output === '0') return true;
      if(output === '1') return false;
      //return Number(output);
    }

    const match = output.match(/=(active|inactive)$/);

    if (match) {
      if(match[1] === 'active') return false;
      else return true;
      //return match[1] === 'active' ? 1 : 0;
    }

    throw new Error(`Nieznany wynik: "${output}"`);
  } catch (error) {
    console.error(`[GPIO ${pin}] Błąd odczytu:`, error.message);
    return null;
  }
}


let doorState = null;

async function updateDoorState() {
  const value = await readGpio(config.doorGpio);
  

  if (value !== null) {
    doorState = value;
  }
}

updateDoorState();
setInterval(updateDoorState, 100);



// --------------------------------------------------
// Interfejs dla RackManagera — synchroniczny
// --------------------------------------------------


function readPeripherals() {
  return {
    door: doorState,

    extTemp: externalTemperature,

    intTemp1: adcValues.intTemp1,
    intTemp2: adcValues.intTemp2,

    'power-volt': adcValues.supplyVoltage,
    'power-curr': adcValues.current,
    'power-watt': (adcValues.supplyVoltage !== null && adcValues.current !== null) ? adcValues.supplyVoltage * adcValues.current : null,

    relay1: relayManager.getRelayState(1),
    relay2: relayManager.getRelayState(2),
  };
}

initAdc();

module.exports = { readPeripherals };
