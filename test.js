// SPDX-FileCopyrightText: 2027 Pixnop
// SPDX-License-Identifier: GPL-3.0-or-later
// node test.js : runs iap.js against a fake bootloader that behaves like GigaDevice's public example.
'use strict';
const assert = require('assert');
const {MODELS, IapError, parseHex, inspect, Bootloader} = require('./iap.js');
const model = MODELS['k11-r2r'], BASE = model.base;

const record = (type, address, data) => {
  const b = [data.length, address >> 8 & 255, address & 255, type, ...data];
  return ':' + Buffer.from([...b, -b.reduce((s, x) => s + x) & 255]).toString('hex').toUpperCase();
};
function makeHex(bytes, base = BASE) {
  const lines = [];
  for (let at = 0; at < bytes.length; at += 16) {
    const address = base + at;
    if (!at || address % 65536 === 0) lines.push(record(4, 0, [address >>> 24, address >>> 16 & 255]));
    lines.push(record(0, address & 65535, bytes.subarray(at, at + 16)));
  }
  return [...lines, record(1, 0, []), ''].join('\r\n');
}
function makeImage(length, text = 'FW K11 R2R') {
  const b = Buffer.alloc(length, 0).map((_, i) => i * 7 + (i >> 8));
  b.writeUInt32LE(0x2000b410, 0); b.writeUInt32LE(BASE + 0x101, 4); b.write(text, 64, 'latin1');
  return new Uint8Array(b);
}

class FakeDevice extends EventTarget {
  constructor({option = 'a55aff00ff00ff00' + '00ffff00ff00ff00', base = BASE, fault = {}} = {}) {
    super();
    // Option bytes: not read protected, first 32 KB (bootloader) write protected, the rest writable.
    Object.assign(this, {option: Buffer.from(option, 'hex'), base, fault, log: [], left: 0, data: 0});
    this.flash = new Uint8Array(512 * 1024).fill(0x55);
    this.collections = [{outputReports: [{reportId: 1, items: [{reportSize: 8, reportCount: 63}]}]}];
  }
  answer(...bytes) {
    const e = new Event('inputreport');
    e.reportId = 2; e.data = new DataView(Uint8Array.from([...bytes, ...Array(16)].slice(0, 16)).buffer);
    setTimeout(() => this.dispatchEvent(e));
  }
  async sendReport(id, report) {
    assert.equal(id, 1); assert.equal(report.length, 63);
    const b = Buffer.from(report); this.log.push(b);
    if (b[0] === 1) this.answer(...this.option);
    else if (b[0] === 5) this.answer(...[0, 8, 16, 24].map(s => this.base >>> s & 255));
    else if (b[0] === 2) {
      this.at = b.readUInt32LE(1) - 0x08000000; this.length = b.readUInt32LE(6);
      this.left = Math.ceil(this.length / 62);
      assert(this.at >= 0x8000, 'bootloader area');
      this.flash.fill(0xFF, this.at, this.at + b[5] * 2048);
      if (!this.fault.erase) this.answer(1);
    } else if (b[0] === 3) {
      if (++this.data === this.fault.breakAt) throw new Error('cable unplugged');
      if (this.data === this.fault.otherAt) this.answer(2); // another program finishes its own update
      if (this.data === this.fault.dropAt || !this.left) return;
      const n = this.left === 1 && this.length % 62 || 62;
      for (let i = 0; i < n; i++) { assert.equal(this.flash[this.at], 0xFF, 'not erased'); this.flash[this.at++] = b[1 + i]; }
      if (!--this.left) this.answer(2);
      await new Promise(r => setTimeout(r)); // like a real DAC, takes some time: an early answer is seen early
    } else assert.fail('unexpected command ' + b[0]);
  }
}
const fails = (code, run) => assert.rejects(async () => run(), e => e instanceof IapError && e.code === code || assert.fail('expected ' + code + ', got ' + e));

(async () => {
  // Every entry is complete, and the number of pages always fits in the one byte of the erase command
  for (const m of Object.values(MODELS))
    assert([1024, 2048, 4096].includes(m.page) && m.base % m.page === 0 && m.limit > m.base && (m.limit - m.base) / m.page < 256
      && m.marker.test && m.known && /^https:/.test(m.news), m.name + ': check its entry in MODELS');

  // Hex files
  const bytes = makeImage(10000), hex = makeHex(bytes), image = parseHex(hex);
  assert.equal(image.start, BASE); assert.deepEqual(image.bytes, bytes);
  assert.deepEqual(parseHex(hex.replaceAll('\r', '').toLowerCase()).bytes, bytes);
  await fails('hex', () => parseHex(hex.replace(/^(:10.{20})(.)/m, (_, a, digit) => a + (digit === '0' ? '1' : '0'))));
  await fails('cut', () => parseHex(hex.split('\r\n').slice(0, -2).join('\n')));
  await fails('hex', () => parseHex('<html>404</html>'));
  await fails('cut', () => parseHex(''));
  const lines = hex.split('\r\n');
  await fails('hex', () => parseHex(lines.toSpliced(300, 1).join('\n'))); // a line is missing
  await fails('hex', () => parseHex(lines.toSpliced(300, 0, lines[300]).join('\n'))); // or there twice

  // Images
  const told = await inspect(model, image);
  assert.equal(told.version, undefined); assert.match(told.sha256, /^[0-9a-f]{64}$/);
  const k11 = {start: BASE, bytes: makeImage(5000, '   K11  \0')};
  await inspect(MODELS.k11, k11);
  await fails('other', () => inspect(MODELS.k11, image));
  await fails('other', () => inspect(model, k11));
  await fails('other', () => inspect(model, {start: BASE, bytes: makeImage(5000, 'FW K15')}));
  await fails('start', () => inspect(model, {start: 0x08000000, bytes}));
  await fails('size', () => inspect(model, {start: BASE, bytes: makeImage(model.limit - BASE + 1)}));
  await fails('vector', () => inspect(model, {start: BASE, bytes: new Uint8Array(10000)}));

  // Flash: lengths that do and do not fill the last report
  for (const length of [10000, 62 * 100, 62 * 100 + 1, 2048 * 3]) {
    const device = new FakeDevice(), image = {start: BASE, bytes: makeImage(length)}, seen = [];
    await new Bootloader(device).flash(model, image, p => seen.push(p));
    assert.deepEqual(device.flash.subarray(0x8000, 0x8000 + length), image.bytes);
    assert(device.flash.subarray(0, 0x8000).every(x => x === 0x55), 'bootloader untouched');
    const end = 0x8000 + Math.ceil(length / 2048) * 2048;
    assert(device.flash.subarray(end).every(x => x === 0x55), 'nothing erased after the image');
    assert.equal(device.log.map(b => b[0]).join(''), '152' + '3'.repeat(Math.floor(length / 62) + 1));
    assert.equal(seen.at(-1), 1);
  }

  // Refusals that must come before anything is erased
  const erased = d => d.log.some(b => b[0] === 2);
  for (const [code, options] of [
    ['locked', {option: '00ffff00ff00ff00ff00ff00ff00ff00'}],   // read protected
    ['locked', {option: 'a55aff00ff00ff00ff0000ffff00ff00'}],   // firmware area write protected
    ['start', {base: 0x08004000}],
  ]) {
    const device = new FakeDevice(options);
    await fails(code, () => new Bootloader(device).flash(model, image));
    assert(!erased(device), code + ' must not erase');
  }
  await fails('notiap', () => new Bootloader({collections: [{outputReports: []}]}));
  await fails('size', () => inspect({...model, limit: undefined}, image));
  for (const page of [undefined, 32]) { // a wrong entry in MODELS
    const device = new FakeDevice();
    await fails('size', () => new Bootloader(device).flash({...model, page}, image));
    assert(!erased(device), 'page ' + page + ' must not erase');
  }

  // An answer that comes too early is not the end of this update
  for (const otherAt of [1, 50, 161]) await fails('reply', () => new Bootloader(new FakeDevice({fault: {otherAt}})).flash(model, image));

  // Accidents, then a second try on the same device
  const device = new FakeDevice({fault: {breakAt: 50}}), boot = new Bootloader(device);
  await fails('gone', () => boot.flash(model, image));
  assert(boot.erased);
  await boot.flash(model, image);
  assert(!boot.erased); assert.deepEqual(device.flash.subarray(0x8000, 0x8000 + bytes.length), bytes);
  boot.inbox.push(Uint8Array.of(2));
  assert.deepEqual(await boot.reply('late', -1), Uint8Array.of(2)); // a sleeping tab looks late, the answer is there
  device.sendReport = () => new Promise(() => {}); // a DAC that takes nothing more
  boot.patience = 20;
  await fails('gone', () => boot.flash(model, image));
  boot.gone = true;
  await fails('gone', () => boot.flash(model, image));
  console.log('ok');
})().catch(e => { console.error(e); process.exit(1); });
