# Device file transfer (read only)

How Circuit Desk downloads projects from a Circuit Tracks over USB, without the SD card. Status: the protocol is checked against one capture (2026-11-24); the command-line script is tested against a simulated Circuit only, not yet against a device, and is not in the app.

## Source

Captured on 2026-11-24 from Novation Components' web app (components.novationmusic.com) while it fetched one project (pack "00_Waves_SoundGhost", slot 31) from a Circuit Tracks on firmware 4486. A listener in the page recorded every SysEx message in both directions and sent nothing itself. Components sent 7 messages and received 48.

**Check:** the 20 data packets, unpacked, gave 160,780 bytes with the same SHA-256 as the `.ncs` Components saved for that slot (`219cbf0bb8b1…`).

## Messages

Every message starts `F0 00 20 29 01 64 03` (Novation, product 0x64) and ends `F7`. Numbers travel as 8 nibbles (u32, big-endian).

| Request | Meaning | Reply |
|---|---|---|
| `40` | Open a transfer session | `…64 08 00` (ack); a `03 04 00…` status message follows |
| `0B 01` | Unknown query; Components sends it first | `0B 01 01` |
| `09 01 00` | Unknown query | `09 01 00 00 00 00 00 06 01 00 0C` |
| `0B 02` | List packs | `0B 02 n`, then `0C 02 i <name>` per pack |
| `0B 03 pack` | List a pack's files | `0B 03 pack lo hi` (count 17 = `11 00`), then `0C 03 pack i NN_SESSION.ncs` per file |
| `01 <u32 0> 03 pack i 02` | Read file `i` (0-based slot) of kind 3, Sessions | `01 <u32 0> 03 pack i 01 <u32 size>`, then data packets |
| (none) | Data packet | `02 <u32 packet, from 1> 03 pack i <7-bit data>` |
| `41` | Close the session | `…64 08 00` |

- **Slot numbering:** file `NN_SESSION.ncs` with `i = NN` is slot `NN + 1` on the device grid.
- **Data packing:** groups of 8 bytes. The first byte holds the high bits: bit k is the high bit of data byte k. Up to 7 data bytes follow.
- **Packet size:** a full packet carries 8,192 bytes, 9,383 on the wire. A project is 20 packets, the last one 5,132 bytes.
- **Untested guess:** the `<u32 0>` in the read request is probably a start offset, since Components always sent 0.
- **Before `40`:** `device-transfer` sends `0B 01` alone and waits 1 s. Upstream reports that a closed session ignores it, and that `40` over an open session damages the project loaded in RAM; if there is an answer the script stops without opening or closing anything.

## Not seen yet

The kinds other than 3 (Sessions) are not used here: 4 Patches, 5 PCM and 6 meta, from `circuit-hacks-rc` `tools/probe35s.py`. Writing a file is a different message, which Components sends when uploading. It is not captured, and Circuit Desk does not send it.

Reading a patch bank would take the same two commands as a project with another kind byte (`0B 04 pack`, `01 <u32 0> 04 pack i 02`). Neither was captured and neither is allowed. Adding them is a decision for the maintainer; it is what a USB backup of the 128 own-synth slots needs ([own-synth-backup.md](own-synth-backup.md)).

## Writing: described upstream, unverified

Everything in this section comes from `circuit-hacks-rc` (MIT): `tools/sd_app.html` (the `Device` class, from line 1174) and `docs/NOTAS.md` (the lines around 1054 and 1258-1261), read at commit 8ef6f07. Upstream says it checked it against the firmware in emulation and not on a device. **We have not captured or tried any of it, and Circuit Desk builds none of these messages.** `T` is the kind, `P` the pack, `I` the file index, `n32` 8 nibbles; all follow the `…64 03` prefix.

| Message | Upstream's meaning |
|---|---|
| `01 <n32 0> T P I 01 <n32 size>` | Start a write; answered by a status |
| `02 <n32 k> T P I <7-bit data>` | Data packet `k` from 1, `0x2000` bytes each; each one answered |
| `03 <n32 n+1> T P I <n32 CRC-32>` | End of the write; the device reads the file back before it answers |
| `04 …` / `05 …` (replies) | Status: accepted / refused, with a count and an error code |
| `07 T P I <name>` / `08 T P I` | Rename (names up to 31 characters) / delete |
| `0A T P I` / `0D T P I` | A file's size / CRC-32 |

Upstream's reader differs from the capture in two places: it appends a second `<n32 0>` to the read request, and a read ends with a `03` packet carrying a CRC-32. It also reads `…64 08 00` as a Shift notice rather than the answer to `40`, which it says is `04`.

Hazards upstream reports, to settle before any write is built:

- A write deletes the old file and its name before any data arrives. Keep a copy first, and rename afterwards.
- A data packet that does not fit the device's cache is dropped and still acknowledged, so use one fixed size.
- A name over 31 characters overwrites the firmware's stack.
- `40` with a session open, or `41` with none, damages the loaded project in RAM.
- A session stops the transport and locks the panel; on mod builds it overwrites about 1.7 s of an unsaved captured sample.
- Writing a patch bank: the stock write replaces the whole file, own-synth bytes included. Mod builds put them back only when the new file carries none.

**What enabling editing over USB would need:** a capture of Components writing a file, compared with the table; a spare pack on the device and a card copy; builders and an allowlist for exactly the captured shapes, dry run by default with `--yes`; then a read-back of every written file. The bytes to write for a patch bank are already produced offline by the own-synth restore.

## Safety

- **Request builders:** `packages/patch/src/transfer.ts` builds the requests above and nothing else.
- **First check:** `assertTransferSend` accepts exactly these shapes and refuses everything else, data packets included. A data packet is what a write would send.
- **Second check:** `app/scripts/device-transfer.ts` checks every message again in the page before it reaches the port.
- **Dry run by default:** without `--yes` the script sends nothing. With `--fake` it talks to a simulated Circuit.

```
npm run app:device-transfer -- list --yes
npm run app:device-transfer -- get 31 32 --yes      # → ~/Circuit Desk/Device/<timestamp>/31_<name>.ncs …
```
