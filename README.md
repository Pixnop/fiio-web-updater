# Unofficial FiiO DAC web updater

Update the firmware of a FiiO desktop DAC from your browser: **<https://pixnop.github.io/fiio-web-updater/>**

For the K11 and the K11 R2R, FiiO only provides a Windows program. This page does the same job in Chrome, Edge or
another Chromium browser, and should work on Linux, macOS, Windows and ChromeOS. There is nothing to install. Your file
goes nowhere: the page is static and contains no code that sends it. It is available in English and French.

GitHub redirects the address above to the maintainer's own domain. That is the name Chrome shows when it asks for
access to the DAC.

This is not a FiiO product. You use it at your own risk.

## Status

The page knows two models, the K11 and the K11 R2R. Against simulated ones, it sends exactly what FiiO's program sends:
the 1,644 reports of a K11 update to V129 are identical, and so are the 3,115 of a K11 R2R update to M79. These tests
ran in Chrome on Linux, some of them in a virtual machine where the DAC is simulated at the USB level, behind the
kernel's real driver. **No real DAC has been updated with this page yet.** If you are the first, please open an issue
and say how it went.

[Kflasher](https://github.com/ishmaildev/kflasher), a separate page for the K11 R2R, speaks the same protocol and its
author has updated a real one with it.

## Using it

The page walks you through it: pick the model, choose the `.hex` file from FiiO's archive, put the DAC in update mode,
connect, install. It takes one or two minutes. Keep the power and the USB cable in place during that time.

Before it erases anything, the page checks the file: format, every checksum, start address, size, vector table. It
refuses a file in which the name of your DAC does not appear, and asks for a confirmation when it does not know the
version. Then it asks the DAC whether its flash is writable and where its firmware starts. FiiO's program asks the DAC
the same two questions, but it ignores the checksums and the model. That matters, because the DAC accepts the firmware
of another model without complaint.

On Linux, browsers are not allowed to open USB HID devices by default. This rule gives the user sitting at the computer
access to the HID devices that carry GigaDevice's vendor number, like the DAC in update mode:

```sh
echo 'KERNEL=="hidraw*", KERNELS=="*:28E9:*", TAG+="uaccess", TAG+="snap_chromium_chromium"' | sudo tee /etc/udev/rules.d/70-fiio-dac.rules
sudo udevadm control --reload
```

Then unplug the USB cable and plug it back in. The second tag is for Ubuntu's own Chromium, which is a Snap and only
sees the devices tagged for it. Close it completely and open it again. We have not tried it on Ubuntu, so if it still
cannot open the DAC, use Chrome or Edge from their own .deb package.

You can also download this repository and open `index.html` directly, without any server. To host it yourself, serve
`index.html` and `iap.js` over HTTPS, since browsers turn WebHID off on plain http. Inside an iframe, the page also
needs `allow="hid"`.

## It does not change the settings

With the official firmware, a K11 R2R only takes the sound, the volume and the mute from USB. Gain, output, oversampling
and lights have no USB command at all, so the knob is the only way to change them, whatever the software.
[K11 Control](https://github.com/AndreyFerral/fiio-k11-r2r-control) gets around this with a modified firmware and a
Windows program.

## Adding a DAC

We went through FiiO's guides and firmware pages and found `GD32_MCU_HID_IAP_Programmer.exe` only for the K11 and the
K11 R2R. The Warmer R2R has the same main chip, but FiiO has not published any firmware for it. The other DACs we could
check have different updaters, and this page does not speak their protocols.

If FiiO updates yours with that program too, it probably only needs an entry in the `MODELS` table at the top of
`iap.js`. The comments there describe each field. Two of them can do harm. The page size depends on the GigaDevice chip,
which the official program shows once the DAC is connected. If it is too small, the page erases more than it should. If
it is too large, part of the old firmware stays in place. The DAC reports success either way. As for the limit, it
protects whatever lies above the firmware, perhaps the factory backup.

The steps shown on the page (update mode, recovery, restart) are those of the K11 and the K11 R2R. Check them against
FiiO's guide for your model.

Open an issue with a link to FiiO's firmware and a screenshot of that program if you would rather not write the entry
yourself. Please do not attach or commit firmware files, they belong to FiiO.

## Working on it

`index.html` is the page, `iap.js` is everything that talks to the DAC, and there is no build step. `node test.js`
(Node 20 or later) runs the update against a fake bootloader. On Linux, `tools/virtual_dac.py` goes further: it creates
a virtual DAC in update mode, which the browser lists like a real one.

The protocol is documented in [PROTOCOL.md](PROTOCOL.md).

## Licence

[GPL-3.0-or-later](LICENSE). Anyone may use, modify and host this page, FiiO included. Whoever distributes a version of
it, hosting it included, has to offer its source code under the same licence.

The checks made on the file and some of the notes on the protocol follow
[Kflasher](https://github.com/ishmaildev/kflasher) (MIT, Copyright (c) 2026 ishmaildev).

FiiO is a trademark of its owner. The name is used here to say which devices the page works with.
