'use strict';
const { EventEmitter } = require('node:events');
class MultiMaxAPI extends EventEmitter {
  sendCommand(nodeId, command, payload = {}) { return this.emit('command', { nodeId, command, payload }); }
  register(device) { if (!device.uid || device.address == null) throw new Error('uid and address required'); this.emit('registered', device); }
  heartbeat(device) { this.emit('heartbeat', device); }
}
module.exports = MultiMaxAPI;
