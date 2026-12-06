// Firmware update. Ports FirmwareUpdate.cs: HID BOOTSEL restart, UF2 validation, copy to the RP2350 drive,
// then wait for the restarted board and verify its firmware ID and board ID.
(function () {
    "use strict";
    const P = window.FightingPadProtocol;
    const Board = window.FightingPadBoard;
    const app = window.FightingPadApp;
    const $ = (id) => document.getElementById(id);
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const ui = {
        status: $("firmware-status"), latest: $("fw-latest"), connected: $("fw-connected"), recovery: $("fw-recovery"),
        file: $("fw-file"), steps: $("fw-steps"), stepText: $("fw-step-text"), drive: $("fw-drive"),
        download: $("fw-download"), cancel: $("fw-cancel"), package: $("fw-package")
    };
    let latest = null;       // { version: "3.6", uf2, sha256, code } from firmware/latest.json, if published
    let job = null;          // active update: { image, expectedId, others, url, watching }

    // "3.6" -> 0x0306, the encoding of the firmware ID and P.versionLabel.
    function versionCode(text) {
        const [major, minor] = String(text).split(".");
        return (Number(major) << 8) | Number.parseInt(minor || "0", 16);
    }

    function showStatus() {
        if (job) return;
        const idle = !app.busy && !app.capture && !app.updating;
        const current = app.baseline?.version;
        let text, newer = false;
        if (!latest) text = app.baseline ? `현재 ${P.versionLabel(current)}` : "최신 버전을 확인하는 중입니다.";
        else if (!app.board) text = `최신 v${latest.version}. 현재 버전은 Fighting Pad를 연결하면 확인할 수 있습니다.`;
        else {
            newer = current < latest.code;
            text = `현재 ${P.versionLabel(current)} · 최신 v${latest.version} · `
                + (newer ? "업데이트 권장" : current === latest.code ? "최신 버전" : "설치 버전이 더 최신입니다.");
        }
        ui.status.textContent = text;
        ui.status.dataset.tone = "";
        ui.connected.disabled = !idle || !app.board;
        ui.recovery.disabled = !idle;
        ui.latest.disabled = !idle || !app.board || !newer;
    }
    app.onRender = showStatus;

    function fail(text) {
        ui.status.textContent = text;
        ui.status.dataset.tone = "error";
        app.setStatus(text, true);
    }

    function chooseFile() {
        return new Promise((resolve) => {
            ui.file.value = "";
            const done = () => { ui.file.removeEventListener("change", done); ui.file.removeEventListener("cancel", done); resolve(ui.file.files[0] || null); };
            ui.file.addEventListener("change", done);
            ui.file.addEventListener("cancel", done);
            ui.file.click();
        });
    }

    async function imageFromFile() {
        const file = await chooseFile();
        if (!file) return null;
        if (file.size > 4 * 1024 * 1024) throw new Error("UF2 파일 크기가 올바르지 않습니다.");
        return P.parseUf2(new Uint8Array(await file.arrayBuffer()));
    }

    async function imageFromLatest() {
        const response = await fetch(new URL(latest.uf2, new URL("firmware/", location.href)), { cache: "no-cache" });
        if (!response.ok) throw new Error("배포 펌웨어를 내려받지 못했습니다.");
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (latest.sha256) {
            const digest = P.hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
            if (digest !== latest.sha256.toUpperCase()) throw new Error("내려받은 펌웨어의 SHA-256이 일치하지 않습니다.");
        }
        return P.parseUf2(bytes);
    }

    async function begin(recovery, source) {
        if (app.busy || app.capture || job || (!recovery && !app.board) || !app.confirmDiscard()) return;
        let image;
        try {
            ui.status.textContent = "UF2 파일을 확인하는 중…";
            image = await source();
        } catch (error) { fail(error.message); return; }
        if (!image) { showStatus(); return; }

        app.updating = true;
        const permitted = (await navigator.hid.getDevices()).filter(app.matches);
        job = { image, expectedId: null, others: new Set(permitted), url: URL.createObjectURL(new Blob([image.bytes])) };
        ui.download.href = job.url;

        if (!recovery) {
            const board = app.board;
            job.others.delete(board.device);
            let ok = false;
            await app.runBusy("Pico 2를 BOOTSEL 모드로 재시작하는 중…", async () => {
                job.expectedId = await board.enterBootsel(app.baseline.id);
                ok = true;
            });
            if (!ok) { finish(); return; }
            await app.closeBoard();
            step(`보드를 BOOTSEL로 재시작했습니다 (${image.id}). RP2350 드라이브가 나타나면 아래 버튼을 눌러 그 드라이브를 선택하세요.`);
        } else {
            step(`${image.id} 확인 완료. BOOTSEL을 누른 채 Pico 2를 연결해 RP2350 드라이브가 나타나면 아래 버튼을 눌러 그 드라이브를 선택하세요.`);
        }
        app.render();
    }

    function step(text) {
        ui.steps.hidden = false;
        ui.stepText.textContent = text;
        ui.status.textContent = text;
        ui.status.dataset.tone = "pending";
        app.setStatus(text);
        ui.drive.disabled = !window.showDirectoryPicker;
    }

    function finish() {
        if (job?.url) URL.revokeObjectURL(job.url);
        job = null;
        ui.steps.hidden = true;
        app.updating = false;
        app.render();
        void app.refreshDevices();
    }

    async function writeToDrive() {
        if (!job) return;
        let directory;
        try {
            directory = await window.showDirectoryPicker({ id: "rp2350", mode: "readwrite" });
        } catch (error) {
            if (error.name === "AbortError") return;
            fail("드라이브를 열 수 없습니다. UF2 다운로드 후 RP2350 드라이브에 직접 복사하세요 · " + error.message);
            return;
        }
        try {
            const info = await (await directory.getFileHandle("INFO_UF2.TXT")).getFile();
            if (info.size > 512 || !P.isRp2350BootInfo(await info.text())) throw new Error();
        } catch {
            fail("선택한 폴더가 RP2350 BOOTSEL 드라이브가 아닙니다. 드라이브의 최상위를 선택하세요.");
            return;
        }
        ui.drive.disabled = true;
        step("RP2350 드라이브에 UF2를 전송하는 중… USB 연결을 유지하세요.");
        let transferError = null;
        try {
            const handle = await directory.getFileHandle("pico2_gpio.uf2", { create: true });
            const writable = await handle.createWritable();
            await writable.write(job.image.bytes);
            await writable.close();
        } catch (error) {
            transferError = error; // the drive may disconnect as the last block lands
        }
        await verify(transferError);
    }

    async function findUpdated(timeoutMs) {
        const started = performance.now();
        do {
            if (!job) return null;
            const others = job.others;
            const devices = (await navigator.hid.getDevices()).filter((d) => app.matches(d) && !others.has(d));
            for (const device of devices) {
                const board = new Board(device);
                try {
                    await board.open();
                    const state = await board.run(() => board.readState());
                    if (job && state.firmware === job.image.id && (!job.expectedId || state.id === job.expectedId)) {
                        const map = await board.run(() => board.readMap(state));
                        return { board, map };
                    }
                } catch { /* not ready yet */ }
                await board.close();
            }
            await sleep(250);
        } while (job && performance.now() - started < timeoutMs);
        return null;
    }

    async function verify(transferError) {
        step("재시작한 Pico 2에서 펌웨어 버전과 키 설정을 확인하는 중…");
        const found = await findUpdated(15000);
        if (!job) { await found?.board.close(); return; }
        if (found) {
            app.loadMap(found.map);
            app.board = found.board;
            app.preferred = found.board.device;
            finish();
            app.setStatus("펌웨어를 업데이트하고 보드 설정을 다시 읽었습니다.");
            app.startMonitor();
            return;
        }
        const text = transferError
            ? "UF2 전송이 완료되지 않았고 재시작도 확인하지 못했습니다. BOOTSEL에서 다시 복구하세요."
            : "UF2를 전송했습니다. 재시작한 보드가 보이지 않으면 장치 추가로 다시 허용하세요.";
        finish();
        if (transferError) fail(text); else app.setStatus(text);
    }

    ui.connected.addEventListener("click", () => void begin(false, imageFromFile));
    ui.recovery.addEventListener("click", () => void begin(true, latest ? imageFromLatest : imageFromFile));
    ui.latest.addEventListener("click", () => void begin(false, imageFromLatest));
    ui.drive.addEventListener("click", () => void writeToDrive());
    ui.download.addEventListener("click", () => {
        if (!job) return;
        step("UF2를 내려받았습니다. 파일을 RP2350 드라이브에 끌어다 놓으면 재시작한 보드를 자동으로 확인합니다.");
        if (!job.watching) {
            job.watching = true;
            (async () => {
                const found = await findUpdated(120000);
                if (!job) { await found?.board.close(); return; }
                if (found) {
                    app.loadMap(found.map);
                    app.board = found.board;
                    app.preferred = found.board.device;
                    finish();
                    app.setStatus("펌웨어를 업데이트하고 보드 설정을 다시 읽었습니다.");
                    app.startMonitor();
                } else {
                    finish();
                    app.setStatus("재시작한 보드를 확인하지 못했습니다. 장치 추가로 다시 허용하세요.");
                }
            })();
        }
    });
    ui.cancel.addEventListener("click", () => { finish(); app.setStatus("펌웨어 업데이트를 취소했습니다."); });

    fetch("firmware/latest.json", { cache: "no-cache" })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
            if (!data?.uf2 || !data?.version) return;
            latest = { ...data, code: versionCode(data.version) };
            ui.package.href = "firmware/" + data.uf2;
            ui.package.textContent = `펌웨어 v${data.version} UF2 다운로드`;
            ui.package.hidden = false;
            showStatus();
        })
        .catch(() => {});
    showStatus();
})();
