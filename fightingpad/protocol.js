// Pico 2 GPIO keyboard (FightingPad v1) HID settings protocol.
// Report bodies are 60 bytes and never include the report ID byte.
// Layouts follow firmware/settings_protocol.h and macro.h in the FightingPadv1 repository.
(function (root) {
    "use strict";

    const P = {
        filter: { vendorId: 0xcafe, productId: 0x4094, usagePage: 0xff60, usage: 0x61 },
        PIN_COUNT: 26,
        POSITION_COUNT: 20,
        BODY: 60,
        SETTINGS_ID: 2, PIN_ID: 3, POSITION_ID: 4, CONFIG_ID: 5,
        VERSION: 1,
        REQUEST_SAVE: 1, REQUEST_BOOTSEL: 2, REQUEST_CAPTURE_ON: 3, REQUEST_CAPTURE_OFF: 4,
        STATUS_PENDING: 1, STATUS_SAVED: 2, STATUS_INVALID: 3, STATUS_FLASH_ERROR: 4, STATUS_BOOTSEL: 5,
        CONFIG_READ: 1, CONFIG_BEGIN: 2, CONFIG_WRITE: 3, CONFIG_COMMIT: 4,
        CHUNK: 44, CHUNK_DATA: 16,
        SLOT_COUNT: 4, MAX_STEPS: 24, MAX_KEYS: 4, MIN_MS: 17, MAX_MS: 5000, BLOB_BYTES: 629,
        FORWARD: 0xf0, BACK: 0xf1, CANCEL: 0xff,
        DEFAULT_LEFT: 0x50, DEFAULT_RIGHT: 0x4f
    };
    const MAGIC = [0x50, 0x32, 0x47, 0x33]; // "P2G3"
    const GPIO = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 26, 27, 28];

    // Settings report (ID 2) body offsets.
    const S = { version: 4, code: 5, nonce: 6, firmware: 10, firmwareLength: 14, keys: 24, board: 50 };
    // Position report (ID 4) body offsets.
    const L = { version: 0, code: 1, nonce: 2, board: 6, keys: 14, positions: 40 };
    // Config report (ID 5) body offsets.
    const C = { version: 0, operation: 1, offset: 2, nonce: 4, board: 8, data: 16 };
    // Combo blob offsets (keyboard_config_t).
    const B = { bindings: 26, left: 46, right: 47, facing: 48, lengths: 49, steps: 53, step: 6 };

    function validUsage(value) {
        return value === 0 || (value >= 0x04 && value <= 0x73) || (value >= 0x87 && value <= 0x8b)
            || (value >= 0x90 && value <= 0x91) || (value >= 0xe0 && value <= 0xe7);
    }

    function gpioName(pin) { return pin ? "GP" + GPIO[pin - 1] : ""; }

    function newNonce() {
        const value = new Uint32Array(1);
        do crypto.getRandomValues(value); while (value[0] === 0);
        return value[0];
    }

    function putU32(bytes, offset, value) {
        for (let i = 0; i < 4; ++i) bytes[offset + i] = (value >>> (8 * i)) & 0xff;
    }
    function getU32(bytes, offset) {
        return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    }
    function hex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase(); }
    function boardBytes(id) {
        if (!/^[0-9A-Fa-f]{16}$/.test(id)) throw new Error("보드 ID가 올바르지 않습니다.");
        return id.match(/../g).map((pair) => Number.parseInt(pair, 16));
    }
    function same(a, b) {
        if (!a || !b || a.length !== b.length) return false;
        for (let i = 0; i < a.length; ++i) if (a[i] !== b[i]) return false;
        return true;
    }

    function validPositions(positions) {
        if (!positions || positions.length !== P.POSITION_COUNT) return false;
        let used = 0;
        for (const pin of positions) {
            if (pin === 0) continue;
            if (pin > P.PIN_COUNT) return false;
            const bit = 2 ** (pin - 1);
            if (Math.floor(used / bit) % 2) return false;
            used += bit;
        }
        return true;
    }

    // Comparable firmware level, or NaN for a malformed ID. Legacy "P2GPIO-FW:xxxx" (v3.x) is the 16-bit hex
    // value; "FPAD-FW:MMmmpp" (v0.1.0 and later, decimal) ranks above every legacy version (NEW + MM.mm.pp).
    const NEW = 0x1000000;
    function firmwareVersion(firmwareId) {
        let m = /^P2GPIO-FW:([0-9A-Fa-f]{4})$/.exec(firmwareId);
        if (m) return Number.parseInt(m[1], 16);
        m = /^FPAD-FW:(\d\d)(\d\d)(\d\d)$/.exec(firmwareId);
        return m ? NEW + Number(m[1]) * 0x10000 + Number(m[2]) * 0x100 + Number(m[3]) : NaN;
    }
    // "0.1.0" (latest.json) -> comparable level.
    function versionFromText(text) {
        const parts = String(text).split(".").map(Number);
        return parts.length === 3 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 99)
            ? NEW + parts[0] * 0x10000 + parts[1] * 0x100 + parts[2] : NaN;
    }
    function versionLabel(version) {
        if (version >= NEW) return `v${(version >> 16) & 0xff}.${(version >> 8) & 0xff}.${version & 0xff}`;
        return `v${version >> 8}.${(version & 0xff).toString(16)}`;
    }

    function hasHeader(body) {
        return body.length === P.BODY && MAGIC.every((b, i) => body[i] === b) && body[S.version] === P.VERSION;
    }

    function decodeState(body) {
        if (!hasHeader(body) || body[S.code] > P.STATUS_BOOTSEL)
            throw new Error("Pico 2에서 예상한 HID 설정 응답을 받지 못했습니다.");
        const firmware = String.fromCharCode(...body.slice(S.firmware, S.firmware + S.firmwareLength));
        if (Number.isNaN(firmwareVersion(firmware)))
            throw new Error("Pico 2 펌웨어 버전 응답이 올바르지 않습니다.");
        const keys = Array.from(body.slice(S.keys, S.keys + P.PIN_COUNT));
        if (!keys.every(validUsage)) throw new Error("Pico 2에서 읽은 키 코드가 올바르지 않습니다.");
        return {
            id: hex(body.slice(S.board, S.board + 8)), keys, firmware,
            nonce: getU32(body, S.nonce), status: body[S.code]
        };
    }

    function encodeRequest(operation, nonce, boardId, keys) {
        if (keys.length !== P.PIN_COUNT || !keys.every(validUsage))
            throw new Error("GPIO 키 설정 또는 보드 ID가 올바르지 않습니다.");
        const body = new Uint8Array(P.BODY);
        body.set(MAGIC, 0);
        body[S.version] = P.VERSION;
        body[S.code] = operation;
        putU32(body, S.nonce, nonce);
        body.set(keys, S.keys);
        body.set(boardBytes(boardId), S.board);
        return body;
    }

    function encodePositionRequest(operation, nonce, boardId, keys, positions) {
        if (keys.length !== P.PIN_COUNT || !keys.every(validUsage) || !validPositions(positions))
            throw new Error("버튼 위치 또는 키 설정이 올바르지 않습니다.");
        const body = new Uint8Array(P.BODY);
        body[L.version] = P.VERSION;
        body[L.code] = operation;
        putU32(body, L.nonce, nonce);
        body.set(boardBytes(boardId), L.board);
        body.set(keys, L.keys);
        body.set(positions, L.positions);
        return body;
    }

    function decodePositionMap(body, expectedId, positionsFixed) {
        if (body.length !== P.BODY || body[L.version] !== P.VERSION)
            throw new Error("Pico 2에서 버튼 위치 설정을 읽지 못했습니다.");
        const id = hex(body.slice(L.board, L.board + 8));
        const keys = Array.from(body.slice(L.keys, L.keys + P.PIN_COUNT));
        const positions = Array.from(body.slice(L.positions, L.positions + P.POSITION_COUNT));
        if (id !== expectedId.toUpperCase() || !validPositions(positions) || !keys.every(validUsage))
            throw new Error("Pico 2의 버튼 위치 데이터가 올바르지 않습니다.");
        return { id, keys, positions, positionsFixed: Boolean(positionsFixed) };
    }

    function decodePressed(body) {
        if (!hasHeader(body)) throw new Error("Pico 2에서 실시간 GPIO 상태를 읽지 못했습니다.");
        return getU32(body, 5) & ((1 << P.PIN_COUNT) - 1);
    }

    function configFrame(operation, boardId, nonce, offset) {
        const body = new Uint8Array(P.BODY);
        body[C.version] = P.VERSION;
        body[C.operation] = operation;
        body[C.offset] = offset & 0xff;
        body[C.offset + 1] = (offset >> 8) & 0xff;
        putU32(body, C.nonce, nonce);
        body.set(boardBytes(boardId), C.board);
        return body;
    }

    // ---- Combo configuration ----
    function emptyCombos() {
        return {
            bindings: new Array(P.POSITION_COUNT).fill(0),
            slots: Array.from({ length: P.SLOT_COUNT }, () => []),
            left: P.DEFAULT_LEFT, right: P.DEFAULT_RIGHT, facingLeft: false
        };
    }

    function copyCombos(c) {
        return {
            bindings: c.bindings.slice(), left: c.left, right: c.right, facingLeft: c.facingLeft,
            slots: c.slots.map((steps) => steps.map((s) => ({ ms: s.ms, keys: s.keys.slice() })))
        };
    }

    function sameCombos(a, b) {
        if (!a || !b || a.left !== b.left || a.right !== b.right || a.facingLeft !== b.facingLeft
            || !same(a.bindings, b.bindings)) return false;
        return a.slots.every((steps, slot) => steps.length === b.slots[slot].length
            && steps.every((s, i) => s.ms === b.slots[slot][i].ms && same(s.keys, b.slots[slot][i].keys)));
    }

    function encodeCombos(combos, keys) {
        if (keys.length !== P.PIN_COUNT || !keys.every(validUsage) || !combos.left || !combos.right
            || combos.left === combos.right || !validUsage(combos.left) || !validUsage(combos.right))
            throw new Error("왼쪽과 오른쪽에 서로 다른 키를 지정하세요.");
        const blob = new Uint8Array(P.BLOB_BYTES);
        blob.set(keys, 0);
        blob.set(combos.bindings, B.bindings);
        blob[B.left] = combos.left;
        blob[B.right] = combos.right;
        blob[B.facing] = combos.facingLeft ? 1 : 0;
        combos.slots.forEach((steps, slot) => {
            if (steps.length > P.MAX_STEPS) throw new Error("한 콤보에 최대 24단계를 넣을 수 있습니다.");
            blob[B.lengths + slot] = steps.length;
            steps.forEach((step, index) => {
                if (!Number.isInteger(step.ms) || step.ms < P.MIN_MS || step.ms > P.MAX_MS || step.keys.length > P.MAX_KEYS
                    || step.keys.some((code) => code === 0 || (!validUsage(code) && code !== P.FORWARD && code !== P.BACK)))
                    throw new Error("콤보 단계의 시간 또는 키가 올바르지 않습니다.");
                const offset = B.steps + (slot * P.MAX_STEPS + index) * B.step;
                blob.set(step.keys, offset);
                blob[offset + 4] = step.ms & 0xff;
                blob[offset + 5] = step.ms >> 8;
            });
        });
        for (const binding of combos.bindings)
            if (binding !== 0 && binding !== P.CANCEL && (binding > P.SLOT_COUNT || combos.slots[binding - 1].length === 0))
                throw new Error("버튼에 연결된 콤보에는 입력 단계를 하나 이상 넣으세요.");
        return blob;
    }

    function decodeCombos(blob) {
        if (blob.length !== P.BLOB_BYTES || blob[B.facing] > 1) throw new Error("보드 콤보 설정을 읽을 수 없습니다.");
        const combos = emptyCombos();
        combos.left = blob[B.left];
        combos.right = blob[B.right];
        combos.facingLeft = blob[B.facing] !== 0;
        const keys = Array.from(blob.slice(0, P.PIN_COUNT));
        combos.bindings = Array.from(blob.slice(B.bindings, B.bindings + P.POSITION_COUNT));
        for (let slot = 0; slot < P.SLOT_COUNT; ++slot) {
            const count = blob[B.lengths + slot];
            if (count > P.MAX_STEPS) throw new Error("보드 콤보 단계 수가 올바르지 않습니다.");
            for (let index = 0; index < count; ++index) {
                const offset = B.steps + (slot * P.MAX_STEPS + index) * B.step;
                combos.slots[slot].push({
                    keys: Array.from(blob.slice(offset, offset + P.MAX_KEYS)).filter((code) => code !== 0),
                    ms: blob[offset + 4] | (blob[offset + 5] << 8)
                });
            }
        }
        encodeCombos(combos, keys); // validates like the Windows app
        return { combos, keys };
    }

    // ---- Key names (Windows app KeyChoice catalog) ----
    const KEY_NAMES = new Map([[0, "미지정"]]);
    function addRange(first, names) { names.forEach((name, i) => KEY_NAMES.set(first + i, name)); }
    addRange(0x04, "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""));
    addRange(0x1e, "1234567890".split(""));
    addRange(0x28, ["Enter", "Esc", "Backspace", "Tab", "Space", "-", "=", "[", "]", "\\", "Non-US #", ";", "'", "`", ",", ".", "/", "Caps Lock"]);
    addRange(0x3a, ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"]);
    addRange(0x46, ["Print Screen", "Scroll Lock", "Pause", "Insert", "Home", "Page Up", "Delete", "End", "Page Down", "→ 오른쪽", "← 왼쪽", "↓ 아래", "↑ 위"]);
    addRange(0x53, ["Num Lock", "숫자패드 /", "숫자패드 *", "숫자패드 -", "숫자패드 +", "숫자패드 Enter", "숫자패드 1", "숫자패드 2", "숫자패드 3",
        "숫자패드 4", "숫자패드 5", "숫자패드 6", "숫자패드 7", "숫자패드 8", "숫자패드 9", "숫자패드 0", "숫자패드 .", "Non-US \\", "메뉴", "Power", "숫자패드 ="]);
    addRange(0x68, ["F13", "F14", "F15", "F16", "F17", "F18", "F19", "F20", "F21", "F22", "F23", "F24"]);
    addRange(0x90, ["한/영 (LANG1)", "한자 (LANG2)"]);
    addRange(0xe0, ["왼쪽 Ctrl", "왼쪽 Shift", "왼쪽 Alt", "왼쪽 Windows", "오른쪽 Ctrl", "오른쪽 Shift", "오른쪽 Alt", "오른쪽 Windows"]);
    addRange(0x87, ["International 1", "International 2", "International 3", "International 4", "International 5"]);

    function keyName(code) {
        if (code === P.FORWARD) return "앞";
        if (code === P.BACK) return "뒤";
        return KEY_NAMES.get(code) ?? "?";
    }

    // ---- UF2 validation (Windows app FirmwareImage.Parse) ----
    const UF2 = { block: 512, page: 256, flash: 0x10000000, settings: 0x103fe000 };
    UF2.maxBlocks = (UF2.settings - UF2.flash) / UF2.page;

    function parseUf2(bytes) {
        if (bytes.length < UF2.block || bytes.length % UF2.block || bytes.length > (UF2.maxBlocks + 1) * UF2.block)
            throw new Error("UF2 파일 크기가 올바르지 않습니다.");
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const u32 = (offset) => view.getUint32(offset, true);
        const count = bytes.length / UF2.block;
        const padding = u32(8) === 0xa000 && u32(12) === 0x10ffff00 && u32(16) === UF2.page && u32(20) === 0
            && u32(24) === 2 && u32(28) === 0xe48bff57 && u32(32 + UF2.page) === 0x9957e304;
        const pages = count - (padding ? 1 : 0);
        if (pages < 1 || pages > UF2.maxBlocks) throw new Error("UF2에 Pico 2 펌웨어가 없습니다.");
        const payload = new Uint8Array(pages * UF2.page);
        const received = new Uint8Array(pages);
        for (let index = 0; index < count; ++index) {
            const start = index * UF2.block;
            if (u32(start) !== 0x0a324655 || u32(start + 4) !== 0x9e5d5157 || u32(start + 508) !== 0x0ab16f30)
                throw new Error("손상된 UF2 블록이 있습니다.");
            if (index === 0 && padding) continue;
            const number = u32(start + 20);
            const address = u32(start + 12);
            if (u32(start + 8) !== 0x2000 || u32(start + 28) !== 0xe48bff59 || u32(start + 16) !== UF2.page
                || u32(start + 24) !== pages || number >= pages || received[number])
                throw new Error("Pico 2 ARM용 UF2 블록이 올바르지 않습니다.");
            if (address < UF2.flash || address >= UF2.settings || address !== UF2.flash + number * UF2.page)
                throw new Error("UF2 플래시 주소가 올바르지 않거나 키 설정 저장 영역과 겹칩니다.");
            payload.set(bytes.subarray(start + 32, start + 32 + UF2.page), number * UF2.page);
            received[number] = 1;
        }
        let text = "";
        for (let i = 0; i < payload.length; i += 8192) text += String.fromCharCode(...payload.subarray(i, i + 8192));
        const match = /(P2GPIO-FW:[0-9A-F]{4}|FPAD-FW:\d{6})\x00/.exec(text);
        const version = match ? firmwareVersion(match[1]) : NaN;
        if (!(version >= 0x0300)) throw new Error("Fighting Pad 펌웨어 UF2를 선택하세요.");
        return { id: match[1], version, bytes };
    }

    function isRp2350BootInfo(text) {
        const lines = text.split("\n");
        return lines.length >= 3 && lines[0].startsWith("UF2 Bootloader v")
            && lines.some((line) => line.replace(/^[ \r\0]+|[ \r\0]+$/g, "").toLowerCase() === "board-id: rp2350");
    }

    Object.assign(P, {
        GPIO, validUsage, validPositions, gpioName, newNonce, hex, same, firmwareVersion, versionFromText, versionLabel,
        decodeState, encodeRequest, encodePositionRequest, decodePositionMap, decodePressed, configFrame,
        emptyCombos, copyCombos, sameCombos, encodeCombos, decodeCombos, keyName, KEY_NAMES, parseUf2, isRp2350BootInfo
    });
    root.FightingPadProtocol = P;
    if (typeof module !== "undefined") module.exports = P;
})(typeof globalThis !== "undefined" ? globalThis : this);
