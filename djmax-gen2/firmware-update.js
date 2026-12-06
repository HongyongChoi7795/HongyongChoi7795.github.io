const firmwareStatus = byId("firmware-status");
const prepareUpdate = byId("firmware-prepare");
const flashUpdate = byId("firmware-flash");
const cancelUpdate = byId("firmware-cancel");
const bootFilter = { vendorId: 0x16c0, productId: 0x0478 };
const flashBase = 0x60000000;
const flashLimit = 2031616;
const blockSize = 1024;
let latestFirmware;
let firmwareBlocks;
let firmwareUpdating = false;

function compareFirmwareVersions(a, b) {
    const parts = b.split(".").map(Number);
    return a.split(".").map(Number).map((part, index) => part - parts[index]).find(Boolean) || 0;
}

function showFirmwareVersion() {
    if (!latestFirmware || deactivatingForUpdate) return;
    prepareUpdate.disabled = !navigator.hid;
    if (!firmwareVersion) {
        firmwareStatus.textContent = `최신 ${latestFirmware.version}. 현재 버전은 ${productName}을 연결하면 확인할 수 있습니다.`;
        return;
    }
    const comparison = compareFirmwareVersions(firmwareVersion, latestFirmware.version);
    prepareUpdate.disabled ||= comparison >= 0;
    firmwareStatus.textContent = `현재 ${firmwareVersion} · 최신 ${latestFirmware.version} · ` +
        (comparison < 0 ? "업데이트 권장" : comparison === 0 ? "최신 버전" : "설치 버전이 더 최신입니다.");
}

function parseTeensyHex(source) {
    let base = 0;
    let ended = false;
    const blocks = new Map();
    for (const line of source.trim().split(/\r?\n/)) {
        if (ended || !/^:(?:[0-9a-f]{2}){5,}$/i.test(line)) throw new Error("Intel HEX 형식 오류");
        const bytes = line.slice(1).match(/../g).map((hex) => Number.parseInt(hex, 16));
        const [length, addressHigh, addressLow, type] = bytes;
        const address = addressHigh * 256 + addressLow;
        if (bytes.length !== length + 5 || (bytes.reduce((sum, byte) => sum + byte, 0) & 255)) {
            throw new Error("Intel HEX 길이 또는 체크섬 오류");
        }
        const data = bytes.slice(4, -1);
        if (type === 0) {
            const start = base + address - flashBase;
            if (start < 0 || start + length > flashLimit || address + length > 65536) {
                throw new Error("업데이트 파일이 장치의 저장 범위를 벗어났습니다.");
            }
            data.forEach((byte, index) => {
                const position = start + index;
                const offset = position - position % blockSize;
                if (!blocks.has(offset)) blocks.set(offset, new Uint8Array(blockSize).fill(255));
                blocks.get(offset)[position % blockSize] = byte;
            });
        } else if (type === 1 && length === 0 && address === 0) {
            ended = true;
        } else if (type === 4 && length === 2 && address === 0) {
            base = (data[0] * 256 + data[1]) * 65536;
        } else if (type !== 5 || length !== 4 || address !== 0) {
            throw new Error("지원하지 않는 Intel HEX 레코드입니다.");
        }
    }
    if (!ended || !blocks.has(0)) throw new Error("업데이트 파일이 불완전합니다.");
    return Array.from(blocks).filter(([offset, data]) => offset === 0 || data.some((byte) => byte !== 255))
        .sort(([a], [b]) => a - b);
}

async function getLatestFirmware() {
    const response = await fetch("firmware/latest.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("최신 업데이트 정보를 읽지 못했습니다.");
    const info = await response.json();
    if (info.board !== "TEENSY40" || !/^\d+\.\d+\.\d+$/.test(info.version) ||
        info.hex !== `DJMAX_GEN2_v${info.version}_teensy.hex` || !/^[a-f0-9]{64}$/.test(info.sha256)) {
        throw new Error("업데이트 정보의 모델 또는 버전이 올바르지 않습니다.");
    }
    return info;
}

async function readLatestImage() {
    const response = await fetch(`firmware/${latestFirmware.hex}`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${productName} 업데이트 파일을 내려받지 못했습니다.`);
    const bytes = await response.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (hash !== latestFirmware.sha256) throw new Error("업데이트 파일 SHA-256 검증에 실패했습니다.");
    return parseTeensyHex(new TextDecoder().decode(bytes));
}

function endFirmwareUpdate() {
    firmwareUpdating = false;
    deactivatingForUpdate = false;
    firmwareBlocks = null;
    flashUpdate.hidden = cancelUpdate.hidden = true;
    prepareUpdate.hidden = false;
    updateControls();
}

document.addEventListener("firmware-connection", showFirmwareVersion);
getLatestFirmware().then((info) => {
    latestFirmware = info;
    showFirmwareVersion();
}).catch((error) => { firmwareStatus.textContent = error.message; });

function isTeensyBootloader(device) {
    return device.vendorId === bootFilter.vendorId && device.productId === bootFilter.productId;
}

async function permittedHidDevices() {
    try { return await navigator.hid.getDevices(); }
    catch { return null; }
}

async function findNewBootloader(runtime, before) {
    // Reuse permission only when the selected controller was present and no bootloader was already visible.
    if (!before?.includes(runtime) || before.some(isTeensyBootloader)) return null;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
        const devices = await permittedHidDevices();
        if (!devices) return null;
        const loaders = devices.filter(isTeensyBootloader);
        if (loaders.length > 1) return null;
        if (!devices.includes(runtime) && loaders.length === 1) return loaders[0];
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
}

// run() blocks other device actions while busy, so the post-update reconnect happens after it returns.
prepareUpdate.addEventListener("click", async () => {
    let installed = null;
    await run(async () => {
        if (!latestFirmware || deactivatingForUpdate || calibration || telemetry?.rest || telemetry?.bottom ||
            (firmwareVersion && compareFirmwareVersions(firmwareVersion, latestFirmware.version) >= 0)) return;
        deactivatingForUpdate = true;
        prepareUpdate.disabled = true;
        firmwareStatus.textContent = "최신 업데이트를 내려받아 검증하고 있습니다.";
        try {
            firmwareBlocks = await readLatestImage();
            const current = link;
            if (current && hidBoot) {
                if (!ready || drafts.size) throw new Error("키 변경을 적용하거나 초기화한 뒤 업데이트하세요.");
                if (ledSaved && ledFields.some((id) => byId(id).value !== ledSaved[id])) {
                    throw new Error("LED 변경을 적용하거나 원래 값으로 되돌린 뒤 업데이트하세요.");
                }
                const before = await permittedHidDevices();
                if (await current.send("BOOT") !== "BOOT READY") throw new Error("부트로더 진입을 확인하지 못했습니다.");
                if (link === current) await disconnect(`${productName}이 업데이트 모드로 전환됩니다.`);
                firmwareStatus.textContent = "브라우저에서 허용한 업데이트 모드 장치를 확인하는 중입니다.";
                const bootloader = await findNewBootloader(current.device, before);
                if (bootloader) {
                    try { installed = await installFromBootloader(bootloader); return; }
                    catch (error) {
                        firmwareStatus.textContent = `설치 실패 · ${error.message}`;
                        prepareUpdate.hidden = true;
                        flashUpdate.hidden = cancelUpdate.hidden = false;
                        return;
                    }
                }
                firmwareStatus.textContent = "처음 사용하거나 장치를 구분할 수 없는 경우 설치를 누르고, 목록에서 Unknown 장치(16c0:0478)를 선택하세요. 업데이트 모드 장치는 이름이 없어 이렇게 표시됩니다.";
            } else {
                firmwareStatus.textContent = "이전 버전에서는 최초 한 번 PROGRAM 버튼을 눌러야 합니다. 누른 뒤 설치를 누르고, 목록에서 Unknown 장치(16c0:0478)를 선택하세요.";
            }
            prepareUpdate.hidden = true;
            flashUpdate.hidden = cancelUpdate.hidden = false;
        } catch (error) {
            endFirmwareUpdate();
            showFirmwareVersion();
            firmwareStatus.textContent = error.message === "ERR RELEASE_KEYS" ? "모든 키를 놓고 보정을 마친 뒤 다시 시도하세요." : error.message;
        }
    });
    if (installed !== null) await finishInstall(installed);
});

cancelUpdate.addEventListener("click", () => {
    if (firmwareUpdating) return;
    endFirmwareUpdate();
    showFirmwareVersion();
});

async function flashTeensy(device) {
    // A Teensy 4.x HalfKay report is a 64-byte address header plus a 1024-byte block.
    const reports = device.collections.flatMap((collection) => collection.outputReports);
    const report = reports.find(({ items }) =>
        items.reduce((bits, item) => bits + item.reportSize * item.reportCount, 0) === 1088 * 8);
    if (!report) throw new Error("업데이트 모드 장치의 출력 보고서 크기를 확인하지 못했습니다.");
    try { await device.open(); }
    catch (error) { throw new Error("업데이트 모드 장치 열기 실패 · " + error.message); }
    let disconnected = false;
    const onDisconnect = (event) => { if (event.device === device) disconnected = true; };
    navigator.hid.addEventListener("disconnect", onDisconnect);
    try {
        let written = 0;
        for (const [offset, bytes] of firmwareBlocks) {
            const payload = new Uint8Array(1088);
            payload[0] = offset & 255;
            payload[1] = (offset >>> 8) & 255;
            payload[2] = (offset >>> 16) & 255;
            payload.set(bytes, 64);
            // HalfKay erases flash after the first block and rejects writes until it finishes;
            // retry like teensy_loader_cli: 45 s for the first 4 blocks, 0.5 s afterwards.
            const deadline = performance.now() + (written < 4 ? 45000 : 500);
            for (;;) {
                try { await device.sendReport(report.reportId, payload); break; }
                catch (error) {
                    if (disconnected || performance.now() >= deadline) {
                        const address = offset.toString(16).toUpperCase();
                        throw new Error(`업데이트 블록 ${written + 1}/${firmwareBlocks.length} (0x${address}) 전송 실패 · ${error.message}`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
            }
            firmwareStatus.textContent = `${productName} 업데이트 전송 중 · ${++written}/${firmwareBlocks.length}`;
        }
        const reboot = new Uint8Array(1088);
        reboot.fill(255, 0, 3);
        firmwareStatus.textContent = `전체 블록 전송 완료 · ${productName} 재시작 중`;
        try { await device.sendReport(report.reportId, reboot); }
        catch {
            // HalfKay may disconnect before the host receives the last write acknowledgement.
            if (!disconnected && device.opened) await new Promise((resolve) => setTimeout(resolve, 500));
            if (!disconnected && device.opened) return false;
        }
        return true;
    } finally {
        navigator.hid.removeEventListener("disconnect", onDisconnect);
        if (!disconnected && device.opened) {
            try { await device.close(); } catch { /* A reboot can invalidate the handle during close. */ }
        }
    }
}

// After flashing, the controller restarts with the same USB identity, so the browser
// keeps its permission: wait for it to come back and connect without a page reload.
async function reconnectAfterUpdate() {
    const deadline = performance.now() + 20000;
    while (performance.now() < deadline) {
        await refreshDevices();
        const device = permittedDevices.find((candidate) => !candidate.opened);
        if (device) {
            await connectDevice(false, device);
            if (link) return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return false;
}

async function installFromBootloader(device) {
    if (!isTeensyBootloader(device)) throw new Error("업데이트 모드 장치가 아닙니다.");
    const rebooted = await flashTeensy(device);
    endFirmwareUpdate();
    showFirmwareVersion();
    return rebooted;
}

async function finishInstall(rebooted) {
    firmwareStatus.textContent = rebooted ?
        `전송을 마쳤습니다. ${productName}이 다시 시작되면 자동으로 연결합니다.` :
        `전체 블록을 전송했습니다. ${productName}이 다시 시작되면 자동으로 연결합니다.`;
    if (await reconnectAfterUpdate()) return;
    firmwareStatus.textContent = rebooted ?
        "자동으로 연결하지 못했습니다. 페이지를 새로고침한 뒤 HID 장치 연결을 눌러 버전을 확인하세요." :
        "재시작 응답을 확인하지 못했습니다. USB를 뽑았다 다시 꽂고 페이지를 새로고침한 뒤 HID 장치 연결을 눌러 버전을 확인하세요.";
}

flashUpdate.addEventListener("click", async () => {
    if (!firmwareBlocks || firmwareUpdating) return;
    firmwareUpdating = true;
    flashUpdate.disabled = cancelUpdate.disabled = true;
    let installed = null;
    try {
        const [device] = await navigator.hid.requestDevice({ filters: [bootFilter] });
        if (!device) {
            firmwareStatus.textContent = "업데이트 모드 장치를 선택하지 않았습니다. 설치 버튼을 눌러 다시 시도하세요.";
            return;
        }
        installed = await installFromBootloader(device);
    } catch (error) {
        firmwareStatus.textContent = `설치 실패 · ${error.message}`;
    } finally {
        firmwareUpdating = false;
        flashUpdate.disabled = cancelUpdate.disabled = false;
    }
    if (installed !== null) await finishInstall(installed);
});
