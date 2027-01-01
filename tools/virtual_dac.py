#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2027 Pixnop
# SPDX-License-Identifier: GPL-3.0-or-later
"""A pretend DAC in update mode, to try the page on Linux without risking a real one.

    sudo setfacl -m u:$USER:rw /dev/uhid     (once per boot)
    python3 tools/virtual_dac.py received.bin

It creates a HID device through /dev/uhid that answers like GigaDevice's public example, and saves the image
it received after every complete transfer. Compare it with the .hex file:

    objcopy -I ihex -O binary firmware.hex expected.bin && cmp expected.bin received.bin

Ctrl+C removes the device. Real hardware is never touched.

Linux queues at most 32 reports for a virtual device and drops the others, where a real DAC makes the computer wait.
If the page says that the DAC did not answer, look for "Output queue is full" in the kernel log and try again.
"""
import os
import struct
import sys

CREATE2, OUTPUT, INPUT2 = 11, 6, 12  # event numbers, from linux/uhid.h
EVENT = 4 + 4376                     # size of struct uhid_event
BASE, PAGE, FLASH = 0x08008000, 2048, 512 * 1024
CHUNK = 62                           # firmware bytes in one report

DESCRIPTOR = bytes.fromhex(
    '05010900a101'                   # Generic Desktop, usage 0
    '85010901150025ff7508953f9182'   # report 1, 63 bytes from the computer
    '85020902150025ff750895108182'   # report 2, 16 bytes to the computer
    'c0')
# Not read protected; the first 32 KB, where the bootloader lives, are write protected.
OPTION_BYTES = bytes.fromhex('a55aff00ff00ff00' '00ffff00ff00ff00')


def main(path):
    device = os.open('/dev/uhid', os.O_RDWR)
    event = lambda kind, body: os.write(device, (struct.pack('<I', kind) + body).ljust(EVENT, b'\0'))
    reply = lambda data: event(INPUT2, struct.pack('<H', 17) + b'\x02' + bytes(data).ljust(16, b'\0'))
    event(CREATE2, struct.pack('<128s64s64sHHIIII', b'GigaDevice GD32 USB IAP in FS Mode', b'', '3REF'.encode(),
                               len(DESCRIPTOR), 3, 0x28E9, 0x028B, 0x0100, 0) + DESCRIPTOR)
    print('The virtual DAC is connected. Ctrl+C to remove it.', flush=True)
    flash, at, length, left = bytearray(FLASH), 0, 0, 0
    while True:
        e = os.read(device, EVENT)
        if struct.unpack_from('<I', e)[0] != OUTPUT:
            continue
        size = struct.unpack_from('<H', e, 4 + 4096)[0]
        report = e[4:4 + size]
        assert size == 64 and report[0] == 1, f'bad report: {report.hex()}'
        command, data = report[1], report[2:]
        if command == 1:
            reply(OPTION_BYTES)
        elif command == 5:
            reply(struct.pack('<I', BASE))
        elif command == 2:
            address, pages, length = struct.unpack_from('<IBI', data)
            print(f'erase {pages} pages at {address:#010x}, {length} bytes announced', flush=True)
            if address < BASE or address % PAGE:
                print('  refused, like the example: no answer', flush=True)
                continue
            at = address - 0x08000000
            flash[at:at + pages * PAGE] = b'\xff' * (pages * PAGE)
            left = -(-length // CHUNK)
            reply([1])
        elif command == 3 and left:
            last = length % CHUNK if left == 1 and length % CHUNK else CHUNK
            assert flash[at:at + last] == b'\xff' * last, f'{at:#x} was not erased'
            flash[at:at + last] = data[:last]
            at, left = at + last, left - 1
            if not left:
                reply([2])
                with open(path, 'wb') as f:
                    f.write(flash[at - length:at])
                print(f'complete: {length} bytes saved to {path}', flush=True)
        elif command not in (3, 4):
            print(f'unknown command {command:#04x}: a real K11 R2R would stop answering', flush=True)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    try:
        main(sys.argv[1])
    except KeyboardInterrupt:
        pass
