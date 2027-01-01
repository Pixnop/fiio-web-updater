// SPDX-FileCopyrightText: 2027 Pixnop
// SPDX-License-Identifier: GPL-3.0-or-later
// Client for GigaDevice's "USB HID IAP" bootloader, the one these DACs start when UPDATE is chosen in their menu.
// The protocol is described in PROTOCOL.md. No DOM in here, so that test.js can run it with node.
'use strict';

// page:   size of a flash page, in bytes
// base:   where the firmware starts (everything below is the bootloader)
// limit:  first address an image may not reach
// marker: how every firmware of that model spells its name, and no firmware of the others
// known:  SHA-256 of the flash image of official releases (the decoded bytes, not the .hex file)
// news:   FiiO's page about this firmware, with the download link
const MODELS = {
  // FiiO gives the same GD32F303RET6 for these two, and both firmwares drive its flash with the same code.
  // The factory backup is probably somewhere above the firmware. Its address is not public: stay in the lower half.
  'k11': {
    name: 'FiiO K11', page: 2048, base: 0x08008000, limit: 0x08040000, marker: / K11 *\0/,
    known: {'ce53c73ed2853360ae1d5fe6a93a1da8baf02e5b73e09c7b8d336b7b28518b60': 'V129'},
    news: 'https://forum.fiio.com/note/showNoteContent.do?id=202311101753541075396',
  },
  'k11-r2r': {
    name: 'FiiO K11 R2R', page: 2048, base: 0x08008000, limit: 0x08040000, marker: /K11 R2R/,
    known: {'9e57219906df6cc5008d376dfa3c4119322495efbe901e059db711cf5e300e5b': 'M79'},
    news: 'https://forum.fiio.com/note/showNoteContent.do?id=202507021516543962607',
  },
};

class IapError extends Error {
  constructor(code, info = {}) { super(code + ' ' + JSON.stringify(info)); Object.assign(this, info, {code}); }
}

// Intel HEX text -> {start, bytes}. Unlike the official tool, refuses wrong checksums and missing lines.
function parseHex(text) {
  const blocks = [];
  let high = 0, ended = false, start, end;
  text.split(/\r\n?|\n/).forEach((raw, i) => {
    const line = raw.trim(), check = ok => { if (!ok) throw new IapError('hex', {line: i + 1}); };
    if (!line) return;
    check(!ended && /^:([0-9a-f]{2}){5,}$/i.test(line));
    const b = Uint8Array.from(line.slice(1).match(/../g), x => parseInt(x, 16));
    check(b.length === b[0] + 5 && b.reduce((sum, x) => sum + x) % 256 === 0);
    const data = b.subarray(4, -1), word = data[0] * 256 + data[1];
    switch (b[3]) {
      case 0: {
        const at = high + b[1] * 256 + b[2];
        start ??= at;
        check(at === (end ?? at)); // each line starts where the previous one ended
        blocks.push(...data); end = at + data.length;
        break;
      }
      case 1: ended = true; break;
      case 2: check(data.length === 2); high = word * 16; break;
      case 4: check(data.length === 2); high = word * 65536; break;
      case 3: case 5: break; // entry point: the bootloader does not use it
      default: check(false);
    }
  });
  if (!ended || !blocks.length) throw new IapError('cut');
  return {start, bytes: Uint8Array.from(blocks)};
}

// Throws when the image cannot be right for this model. Returns its fingerprint, and its version if it is an official one.
async function inspect(model, {start, bytes}) {
  const end = start + bytes.length, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (start !== model.base) throw new IapError('start', {start, base: model.base});
  if (!(end <= model.limit)) throw new IapError('size', {end, limit: model.limit});
  // A Cortex-M image starts with its stack pointer (in RAM) and its reset handler (in the image, Thumb bit set).
  const stack = bytes.length > 8 && view.getUint32(0, true), reset = bytes.length > 8 && view.getUint32(4, true);
  if (stack >>> 20 !== 0x200 || stack % 4 || !(reset & 1) || reset < start || reset >= end) throw new IapError('vector');
  const text = new TextDecoder('latin1').decode(bytes), named = m => m.marker.test(text);
  if (!named(model)) throw new IapError('other', {other: Object.values(MODELS).find(named)?.name});
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
  return {sha256, version: model.known[sha256]};
}

const le32 = n => [n, n >>> 8, n >>> 16, n >>> 24].map(x => x & 255);

class Bootloader {
  // device: an opened HIDDevice
  constructor(device) {
    this.device = device;
    this.gone = false;   // set by the page when the device disconnects
    this.erased = false; // the old firmware is gone and the new one is not complete
    this.patience = 10000; // ms the DAC may take to accept one report. Windows itself would wait forever.
    this.inbox = [];
    const out = device.collections.flatMap(c => c.outputReports).find(r => r.reportId === 1);
    this.size = out ? out.items.reduce((n, i) => n + i.reportSize * i.reportCount, 0) / 8 : 0;
    if (this.size < 16) throw new IapError('notiap');
    device.addEventListener('inputreport', e => { if (e.reportId === 2) this.inbox.push(new Uint8Array(e.data.buffer)); });
  }

  // Every command is one full output report, padded with zeros.
  async send(command, bytes = []) {
    const report = new Uint8Array(this.size);
    report[0] = command;
    report.set(bytes, 1);
    if (this.gone) throw new IapError('gone');
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(no, this.patience, new Error('report not accepted')); });
    await Promise.race([this.device.sendReport(1, report), late])
      .catch(cause => { throw new IapError('gone', {cause}); }).finally(() => clearTimeout(timer));
  }

  async reply(step, ms) {
    // The answer is looked for before the clock: in a hidden tab, this timer can sleep for a minute.
    for (const end = Date.now() + ms; !this.inbox.length; await new Promise(r => setTimeout(r, 5)))
      if (this.gone || Date.now() > end) throw new IapError(this.gone ? 'gone' : 'timeout', {step});
    return this.inbox.shift();
  }

  async ask(step, ms, command, bytes) {
    this.inbox.length = 0;
    await this.send(command, bytes);
    return this.reply(step, ms);
  }

  // Reads only: can this image be written? Same questions, in the same order, as the official tool.
  async check({start, bytes}) {
    const option = await this.ask('option bytes', 3000, 1);
    if (option[0] !== 0xA5) throw new IapError('locked');
    // One write-protection bit per 4 KB, the last one covers the rest of the flash. 1 = writable.
    const sector = address => Math.min(31, (address - 0x08000000) >>> 12);
    for (let s = sector(start); s <= sector(start + bytes.length - 1); s++)
      if (!(option[8 + 2 * (s >> 3)] >> (s & 7) & 1)) throw new IapError('locked');
    const b = await this.ask('base address', 3000, 5), base = new DataView(b.buffer).getUint32(0, true);
    if (base !== start) throw new IapError('start', {start, base});
  }

  async flash(model, image, progress = () => {}) {
    const {start, bytes} = image, chunk = this.size - 1, pages = Math.ceil(bytes.length / model.page);
    if (!(pages > 0 && pages < 256)) throw new IapError('size'); // the count has one byte in the erase command
    await this.check(image);
    this.erased = true;
    const erase = await this.ask('erase', 60000, 2, [...le32(start), pages, ...le32(bytes.length)]);
    if (erase[0] !== 1) throw new IapError('reply', {step: 'erase'});
    // Reports carry no address and no number: one that fails cannot be sent again, the whole flash must restart.
    // Like the official tool, always end with a report holding the remainder, even an empty one.
    for (let at = 0; at <= bytes.length; at += chunk) {
      // The DAC has nothing to say before the last byte: another program must be writing to it too.
      if (this.inbox.length && at < bytes.length) throw new IapError('reply', {step: 'write'});
      await this.send(3, bytes.subarray(at, at + chunk));
      progress(Math.min(1, (at + chunk) / bytes.length));
    }
    const done = await this.reply('end', 10000);
    if (done[0] !== 2) throw new IapError('reply', {step: 'end'});
    this.erased = false;
  }
}

if (typeof module !== 'undefined') module.exports = {MODELS, IapError, parseHex, inspect, Bootloader};
