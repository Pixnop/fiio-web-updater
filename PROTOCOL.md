# The update protocol

The Windows updater that FiiO ships, `GD32_MCU_HID_IAP_Programmer.exe`, was written by GigaDevice, who makes the
microcontroller inside these DACs. It talks plain USB HID to a small bootloader. This page describes that
conversation for the K11 and the K11 R2R. FiiO gives both the same chip and the same program, down to the last byte.

Two sources agree on it: the program itself, disassembled and recorded while it updated a simulated DAC, and
[version 1.1.0 of GigaDevice's example bootloader][old], published as source code. The
[Kflasher](https://github.com/ishmaildev/kflasher) project captured the USB traffic of a real K11 R2R and saw the same
bytes. We have not read FiiO's actual bootloader, so what it does in unusual cases is unknown.

[old]: https://github.com/CommunityGD32Cores/gigadevice-firmware-and-docs/tree/main/GD32F30x/GD32F30x_Firmware_Library_V1.1.0/Project/USBD/HID_IAP

## The device

In update mode the DAC disappears as a sound card and comes back as vendor `28E9`, product `028B`, named
`GD32 USB IAP in FS Mode`. Its HID collection has usage page 1 and usage 0. The official tool lists everything that
matches those last two values, whatever the vendor. On one of our computers it offered the lighting controller of the
motherboard, with nothing to stop you from picking it. Do not trust the product number it displays either. It shows
`0189` for our simulated DAC, which announces `028B` like a real K11 R2R, and for the K11 in FiiO's own guide.

The USB serial number is made of four bytes that identify the chip, `3REF` in ASCII for the GD32F303RET6 of these two.
Operating systems show them as two odd characters. The official tool deduces the flash and page sizes from them. WebHID
does not expose the serial number, and it would not tell a K11 from a K11 R2R anyway. That is why this page asks for
the model.

## Reports

The computer sends 64-byte reports: `01`, a command, then data padded with zeros. The DAC answers with reports that
start with `02`. No answer says which command it belongs to.

| Command | Data | Answer |
|---|---|---|
| `01` read option bytes | | the 16 option bytes |
| `05` read base address | | address, 32 bits little endian (`00 80 00 08`) |
| `02` erase | address (4 bytes), number of pages (1), image length (4) | `01`, once the erase loop ends |
| `03` write | up to 62 bytes of firmware | none |
| `04` leave | | none, the chip restarts |

`06` only exists in other versions of this protocol. Never send it to a K11 R2R: Kflasher saw a real one stop listening
until it entered update mode again.

GigaDevice has since changed the protocol without changing the USB identifiers. In
[version 3.0.3](https://github.com/GigaDevice-GD32-MCU/GD32F30x_Firmware_Library) of the example, `02` is laid out
differently, every `03` carries its own address and gets its own answer, and `06` writes the option bytes. Another DAC
that shows up under the same name may well speak that version. This page then stops at its first question, because the
answer does not start with `A5`.

## An update

1. `01`, and the first option byte must be `A5`. Anything else means the flash is read protected.
   Bytes 8, 10, 12 and 14 hold the write protection, one bit per 4 KB and the last one for all the rest, 0 for
   protected.
2. `05`, and the answer must be the address where the firmware file starts.
3. `02`. For the M79 firmware of the K11 R2R: `01 02 00 80 00 08 5F 90 F1 02 00`, that is 95 pages of 2 KB and 192,912
   bytes. For the V129 of the K11: `01 02 00 80 00 08 32 40 8D 01 00`, 50 pages and 101,696 bytes.
4. `03` as many times as needed. Always finish with a report that holds the remainder, even an empty one when the
   length is a multiple of 62, because some versions of the bootloader wait for it.
5. The DAC sends `02 02` once it has counted every report.

The user then leaves update mode with the knob. The official procedure never sends `04`.

## What can go wrong

Write reports carry neither an address nor a number. If one is lost, everything after it lands in the wrong place, so
a failed write means starting again from the erase command. That stays possible after a power cut: FiiO says that the
DAC then returns to update mode by itself.

`02 01` and `02 02` only prove that the erase loop ended and that the right number of reports arrived. GigaDevice's
example ignores the errors of the flash itself. There is no checksum, no way to read the flash back and no check of the
model: owners of a K11 R2R have
[installed the firmware of the plain K11](https://forum.fiio.com/note/showNoteContent.do?id=202311101753541075396)
(comments 24, 43 and 44), "successfully", and had to restore the factory version. All verification has to happen before
the first erase.

The official tool also ignores the checksums inside the `.hex` file. This page refuses a file that has a wrong one.
