const byId = (id) => document.getElementById(id);
const connect = byId("connect");
const knownDevices = byId("known-devices");
const addDevice = byId("add-device");
let permittedDevices = [];
let deviceRefresh = 0;

async function refreshDevices() {
    if (!navigator.hid?.getDevices) return;
    const revision = ++deviceRefresh;
    try {
        const devices = await navigator.hid.getDevices();
        if (revision !== deviceRefresh) return;
        const previous = permittedDevices[Number(knownDevices.value)];
        permittedDevices = devices.filter((device) => device.vendorId === djmaxHidFilter.vendorId &&
            device.productId === djmaxHidFilter.productId &&
            device.collections.some((collection) => collection.usagePage === djmaxHidFilter.usagePage &&
                collection.usage === djmaxHidFilter.usage));
        knownDevices.replaceChildren(...permittedDevices.map((device, index) =>
            new Option(`DJMAX Con Gen2${permittedDevices.length > 1 ? ` (${index + 1})` : ""}`, index)));
        if (permittedDevices.includes(previous)) knownDevices.value = String(permittedDevices.indexOf(previous));
        updateControls();
    } catch {
        // The browser chooser remains available if enumeration fails.
    }
}
const keyNames = ["L Shift", "A", "S", "D", "C", ",", "L", ";", "'", "R Shift"];
const keySlots = [1, 2, 3, 4, 4, 6, 6, 7, 8, 9];
const defaultKey = { enabled: false, act: 1500, down: 200, up: 200, span: 0 };
const distances = ["act", "down", "up"];
const ledFields = ["format", "pixels", "brightness"];
const presetButtons = Array.from(document.querySelectorAll("[data-preset]"));
const configs = [];
const drafts = new Map();
let link;
let ready = false;
let busy = false;
let selected = 0;
let telemetry = null;
let calibration = null;
let ledSaved = null;
let firmwareVersion = null;
let hidBoot = false;
let deactivatingForUpdate = false;
let picoConnected = null;
let picoMonitor;

const keys = keyNames.map((name, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "keycap";
    button.style.gridColumn = keySlots[index];
    button.style.gridRow = index === 4 || index === 5 ? 2 : 1;
    button.setAttribute("aria-label", `A${index} ${name}`);
    const label = document.createElement("span");
    label.textContent = name;
    const detail = document.createElement("small");
    const meter = document.createElement("progress");
    meter.max = 3500;
    meter.value = 0;
    meter.setAttribute("aria-hidden", "true");
    button.append(label, detail, meter);
    button.addEventListener("click", () => {
        selected = index;
        renderKeyEditor();
    });
    byId("live").append(button);
    return { button, detail, meter };
});

function message(text, tone = "idle") {
    const status = byId("status");
    status.textContent = text;
    status.dataset.tone = tone;
}

function indicator(id, text, tone = "idle") {
    const target = byId(id);
    if (target.textContent !== text) target.textContent = text;
    target.dataset.tone = tone;
}

function millimeters(value) {
    return `${(value / 1000).toFixed(value % 10 ? 3 : 2)} mm`;
}

function displayRange(id, text) {
    const value = byId(id + "-value");
    if (value instanceof HTMLInputElement) {
        if (document.activeElement !== value) value.value = text.split(" ")[0];
    } else {
        value.textContent = text;
        const exact = byId("brightness-exact");
        if (document.activeElement !== exact) exact.value = byId("brightness").value;
    }
    byId(id).setAttribute("aria-valuetext", text);
}

function renderTravel() {
    const amount = telemetry?.positions[selected] || 0;
    const calibrated = Boolean(configs[selected]?.span);
    const valid = telemetry && (telemetry.valid & (1 << selected));
    const readable = calibrated && valid && !telemetry.rest && !telemetry.bottom;
    if (byId("selected-travel").value !== (readable ? amount : 0)) byId("selected-travel").value = readable ? amount : 0;
    const value = readable ? millimeters(amount) : "— mm";
    if (byId("travel-value").textContent !== value) byId("travel-value").textContent = value;

    const marker = byId("act-marker");
    marker.hidden = !readable;
    if (readable) marker.style.left = `${configs[selected].act / 35}%`;
    const note = !ready ? "연결 대기" : telemetry?.rest || telemetry?.bottom ? "측정 중" :
        !calibrated ? "끝점 보정 후 깊이 표시" : !valid ? "센서 신호 대기" : "보라색 표시 · 최초 작동점";
    if (byId("travel-note").textContent !== note) byId("travel-note").textContent = note;
}

function renderKeyEditor() {
    const saved = configs[selected];
    const draft = drafts.get(selected);
    const config = draft || saved || defaultKey;
    byId("selected-channel").textContent = byId("selected-key-label").textContent = `A${selected}`;
    byId("selected-name").textContent = keyNames[selected];
    byId("key-status").textContent = !ready ? "장치를 연결하면 선택한 키의 설정을 읽습니다." :
        draft ? "아직 적용하지 않은 변경이 있습니다." :
        saved?.span ? "끝점 보정 완료" : "끝점을 측정하면 래피드 트리거를 켤 수 있습니다.";
    byId("key-status").dataset.tone = draft ? "pending" : "idle";
    byId("enabled").checked = config.enabled;
    for (const id of distances) {
        byId(id).value = config[id];
        displayRange(id, millimeters(config[id]));
    }
    for (const button of presetButtons) {
        const preset = Number(button.dataset.preset);
        button.setAttribute("aria-pressed", String(config.down === preset && config.up === preset));
    }
    keys.forEach(({ button, detail }, index) => {
        button.setAttribute("aria-pressed", String(index === selected));
        button.dataset.draft = String(drafts.has(index));
        detail.textContent = `A${index}${configs[index]?.enabled ? " · RT" : ""}`;
    });
    renderTravel();
    updateControls();
}

function editKey() {
    const saved = configs[selected];
    if (!saved) return;
    const draft = {
        enabled: byId("enabled").checked, act: Number(byId("act").value),
        down: Number(byId("down").value), up: Number(byId("up").value)
    };
    if (["enabled", ...distances].some((field) => draft[field] !== saved[field])) drafts.set(selected, draft);
    else drafts.delete(selected);
    renderKeyEditor();
}

function updateControls() {
    const calibrating = Boolean(calibration || telemetry?.rest || telemetry?.bottom);
    const disabled = !ready || busy || deactivatingForUpdate;
    byId("key-controls").disabled = disabled || calibrating;
    const ledVisible = ready && picoConnected === true;
    byId("led").hidden = !ledVisible;
    byId("led-controls").disabled = disabled || !ledVisible;
    const module = byId("pico-state");
    module.hidden = !ready || picoConnected === null;
    if (!module.hidden) indicator("pico-state", picoConnected ? "LED 모듈 있음" : "LED 모듈 없음", picoConnected ? "ok" : "idle");
    byId("calibration-controls").disabled = disabled || calibrating;
    byId("enabled").disabled = !configs[selected]?.span;
    byId("bottom").disabled = !(telemetry?.valid & (1 << selected));
    const apply = byId("apply-key");
    apply.disabled = !drafts.has(selected);
    byId("apply-led").disabled = !ledSaved || !ledFields.some((id) => byId(id).value !== ledSaved[id]);
    byId("save").disabled = disabled || calibrating;
    connect.disabled = busy || deactivatingForUpdate;
    knownDevices.hidden = addDevice.hidden = Boolean(link) || !permittedDevices.length;
    knownDevices.disabled = addDevice.disabled = connect.disabled;
    connect.textContent = link ? "연결 해제" : "HID 장치 연결";
}

async function run(action) {
    if (busy) return;
    busy = true;
    updateControls();
    try { await action(); }
    catch (error) {
        if (error.name === "SecurityError" || error.name === "NotAllowedError") {
            message("브라우저가 장치 접근을 차단했습니다. HTTPS 또는 localhost의 일반 탭에서 다시 여세요.", "error");
        } else {
            message(error.message === "ERR RELEASE_KEYS" ? "모든 키를 놓고 보정이 끝난 뒤 다시 저장하세요." : error.message, "error");
        }
    }
    finally { busy = false; updateControls(); }
}

async function readKey(device, index) {
    const fields = (await device.send(`GET ${index}`)).split(" ");
    if (fields.length !== 7 || fields[0] !== "CFG" || Number(fields[1]) !== index) {
        throw new Error(`A${index} 키 설정을 읽지 못했습니다.`);
    }
    const [enabled, act, down, up, span] = fields.slice(2).map(Number);
    return { enabled: enabled === 1, act, down, up, span };
}

function showLed(payload, refreshFields = true) {
    const [kind, format, pixels, brightness, supported, applied, connected] = payload.split(" ");
    if (kind !== "LED" || (connected !== "0" && connected !== "1")) {
        throw new Error("LED 설정 응답을 읽지 못했습니다.");
    }
    picoConnected = connected === "1";
    if (refreshFields) {
        ledSaved = { format, pixels, brightness };
        for (const id of ledFields) byId(id).value = ledSaved[id];
        displayRange("brightness", `${Math.round(Number(brightness) * 100 / 255)}%`);
    }
    const waiting = picoConnected && supported === "1" && applied !== "1";
    const text = !picoConnected ? "LED 모듈 없음" : supported !== "1" ? "LED 모듈 펌웨어 업데이트 필요" :
        waiting ? "LED 모듈 적용 대기" : "LED 모듈 적용됨";
    if (byId("led-status").textContent !== text) byId("led-status").textContent = text;
    updateControls();
    return waiting;
}

function watchPico(current) {
    let checking = false;
    picoMonitor = setInterval(async () => {
        if (!ready || busy || checking || link !== current) return;
        checking = true;
        try {
            const response = await current.send("LEDGET");
            if (link === current) showLed(response, false);
        } catch {
            // Keep the last confirmed Pico state if a poll times out.
        } finally { checking = false; }
    }, 1500);
}

function showTelemetry(fields) {
    const previous = telemetry;
    telemetry = {
        pressed: Number.parseInt(fields[1], 16), valid: Number.parseInt(fields[2], 16),
        rest: fields[3] === "1", bottom: fields[4] === "1", positions: fields[9].split(",").map(Number)
    };
    keys.forEach(({ button, meter }, index) => {
        const pressed = String(Boolean(telemetry.pressed & (1 << index)));
        const position = telemetry.positions[index] || 0;
        if (button.dataset.pressed !== pressed) button.dataset.pressed = pressed;
        if (meter.value !== position) meter.value = position;
    });
    const calibrationStatus = byId("calibration-status");
    if (telemetry.rest && !previous?.rest) calibrationStatus.textContent = "놓은 위치를 측정 중입니다. 모든 키를 놓으세요.";
    if (!telemetry.rest && previous?.rest) {
        if (calibration === "rest") calibration = null;
        calibrationStatus.textContent = "놓은 위치 측정 완료. 키를 선택해 끝점을 측정하세요.";
    }
    if (!telemetry.bottom && previous?.bottom && calibration === "bottom") calibration = null;
    const saved = fields[7];
    if (saved === "0") indicator("save-status", "자동 저장 대기", "pending");
    if (saved === "1") indicator("save-status", "장치에 저장됨", "ok");
    if (saved === "2") indicator("save-status", "저장 실패", "error");
    renderTravel();
    if (previous?.rest !== telemetry.rest || previous?.bottom !== telemetry.bottom ||
        previous?.valid !== telemetry.valid) updateControls();
}

function onDeviceEvent(payload) {
    const fields = payload.split(" ");
    if (fields[0] === "T" && fields.length === 10) showTelemetry(fields);
    if (fields[0] === "CAL_DONE") {
        const index = Number(fields[1]);
        if (configs[index]) configs[index].span = Number(fields[2]);
        calibration = null;
        byId("calibration-status").textContent = `A${index} 끝점 측정 완료. 래피드 트리거를 켤 수 있습니다.`;
        renderKeyEditor();
    }
    if (fields[0] === "CAL_ERROR") {
        calibration = null;
        byId("calibration-status").textContent = "끝점 측정 실패. 키를 끝까지 누른 채 2초간 유지하세요.";
        updateControls();
    }
    if (fields[0] === "SAVED") indicator("save-status", "장치에 저장됨", "ok");
    if (fields[0] === "SAVE_ERROR") indicator("save-status", "저장 실패", "error");
}

async function disconnect(text, tone = "idle") {
    const old = link;
    link = null;
    firmwareVersion = null;
    hidBoot = false;
    document.dispatchEvent(new Event("firmware-connection"));
    clearInterval(picoMonitor);
    picoConnected = null;
    ready = false;
    calibration = null;
    telemetry = null;
    configs.length = 0;
    drafts.clear();
    ledSaved = null;
    for (const { button, meter } of keys) { button.dataset.pressed = "false"; meter.value = 0; }
    byId("format").value = "1";
    byId("pixels").value = "3";
    byId("brightness").value = "255";
    displayRange("brightness", "100%");
    byId("led-status").textContent = "LED 모듈 상태를 확인하려면 장치를 연결하세요.";
    byId("calibration-status").textContent = "모든 키를 놓은 위치부터 측정하세요.";
    indicator("connection-state", "연결 안 됨");
    indicator("save-status", "저장 대기");
    renderKeyEditor();
    try { if (old) await old.close(); }
    finally { message(text, tone); }
}

function connectDevice(forcePicker = false, preferredDevice = null) {
    return run(async () => {
        if (link) {
            await disconnect(drafts.size ? "연결이 해제됐습니다. 적용하지 않은 키 변경은 장치에 저장되지 않았습니다." : "연결이 해제됐습니다.");
            return;
        }
        if (!navigator.hid) {
            message("이 페이지에서 WebHID를 사용할 수 없습니다. Firefox라면 WebHID 확장과 데몬을 확인하세요.", "error");
            return;
        }
        let device = preferredDevice || (forcePicker ? null : permittedDevices[Number(knownDevices.value)]);
        if (!device) {
            message("장치 선택 창에서 DJMAX Con Gen2를 선택하세요. 이전 펌웨어에서는 USB Serial로 표시될 수 있습니다.");
            try { [device] = await navigator.hid.requestDevice({ filters: [djmaxHidFilter] }); }
            catch (error) {
                if (error.name === "SecurityError" || error.name === "NotAllowedError") throw error;
                throw new Error("브라우저에서 HID 장치를 검색하지 못했습니다 · " + error.message);
            }
            void refreshDevices();
        }
        if (!device) {
            message("장치를 선택하지 않았습니다. 목록이 비어 있으면 Teensy에 HID 펌웨어를 설치하고 USB를 다시 연결하세요.");
            return;
        }
        const current = new HidLink(device, (payload) => {
            if (link === current) onDeviceEvent(payload);
        }, (error) => {
            if (link === current) void disconnect(error.message, "error").catch((failure) => message(failure.message, "error"));
        });
        link = current;
        indicator("connection-state", "연결 중", "pending");
        message(`DJMAX Con Gen2 연결 및 펌웨어 확인 중…`);
        try {
            const version = await current.open();
            firmwareVersion = version;
            try {
                const [kind, build, board, boot] = (await current.send("FWINFO")).split(" ");
                if (kind === "FWINFO" && board === "TEENSY40" && /^\d+\.\d+\.\d+$/.test(build)) {
                    firmwareVersion = build;
                    hidBoot = boot === "HIDBOOT";
                }
            } catch (error) {
                if (error.message !== "ERR COMMAND") throw error;
            }
            for (let index = 0; index < keyNames.length; ++index) configs[index] = await readKey(current, index);
            showLed(await current.send("LEDGET"));
            ready = true;
            watchPico(current);
            indicator("connection-state", "USB HID 연결됨", "ok");
            message(`펌웨어 ${firmwareVersion} · 키를 선택해 설정을 시작하세요.`);
            document.dispatchEvent(new Event("firmware-connection"));
            renderKeyEditor();
        } catch (error) {
            if (link === current) await disconnect(error.message, "error");
        }
    });
}

connect.addEventListener("click", () => connectDevice());
addDevice.addEventListener("click", () => connectDevice(true));
async function connectFromHomepage() {
    await refreshDevices();
    const params = new URLSearchParams(location.search);
    if (!params.has("device")) return;
    const name = params.get("device");
    const matches = permittedDevices.filter((device) => (device.productName || "") === name);
    if (matches.length === 1) {
        const device = matches[0];
        knownDevices.value = String(permittedDevices.indexOf(device));
        await connectDevice(false, device);
        return;
    }
    const index = Number(params.get("slot"));
    if (matches.length > 1 && params.has("slot") && Number.isInteger(index) && matches[index]) {
        knownDevices.value = String(permittedDevices.indexOf(matches[index]));
        message("같은 이름의 장치가 여러 개 있습니다. 선택한 장치를 확인한 뒤 연결하세요.");
    } else {
        message("홈페이지에서 선택한 장치를 찾지 못했습니다. USB 연결을 확인하세요.", "error");
    }
}

void connectFromHomepage();
navigator.hid?.addEventListener("connect", refreshDevices);
if (location.protocol === "file:") message("파일로 열었습니다. 장치 선택이 차단되면 Start_Web.cmd로 다시 여세요.");
navigator.hid?.addEventListener("disconnect", ({ device }) => {
    void refreshDevices();
    if (link?.device === device) void disconnect("장치가 분리됐습니다.").catch((error) => message(error.message, "error"));
});

for (const id of ["enabled", ...distances]) byId(id).addEventListener("input", editKey);
for (const id of distances) {
    const exact = byId(id + "-value");
    exact.addEventListener("input", () => {
        if (!exact.validity.valid) return;
        byId(id).value = Math.round(exact.valueAsNumber * 1000);
        editKey();
    });
}
for (const button of presetButtons) button.addEventListener("click", () => {
    byId("down").value = byId("up").value = button.dataset.preset;
    editKey();
});
byId("keys").addEventListener("submit", (event) => {
    event.preventDefault();
    const index = selected;
    const draft = drafts.get(index);
    if (!draft) return;
    void run(async () => {
        const current = link;
        await current.send(`SET ${index} ${Number(draft.enabled)} ${draft.act} ${draft.down} ${draft.up}`);
        if (link !== current) return;
        configs[index] = { ...configs[index], ...draft };
        drafts.delete(index);
        indicator("save-status", "자동 저장 대기", "pending");
        message(`A${index} 키에 적용했습니다. 키를 놓으면 자동으로 저장합니다.`, "ok");
        renderKeyEditor();
    });
});

for (const id of ledFields) byId(id).addEventListener("input", () => {
    displayRange("brightness", `${Math.round(Number(byId("brightness").value) * 100 / 255)}%`);
    updateControls();
});
byId("brightness-exact").addEventListener("input", ({ target }) => {
    if (!target.validity.valid) return;
    byId("brightness").value = target.value;
    displayRange("brightness", `${Math.round(target.valueAsNumber * 100 / 255)}%`);
    updateControls();
});
byId("led").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!ready || !picoConnected) return;
    void run(async () => {
        const current = link;
        const values = ledFields.map((id) => byId(id).value);
        const currentStatus = await current.send("LEDGET");
        if (link !== current) return;
        showLed(currentStatus, false);
        if (!picoConnected) return;
        const response = await current.send(`LEDSET ${values.join(" ")}`);
        if (link !== current) return;
        let pending = showLed(response);
        indicator("save-status", "자동 저장 대기", "pending");
        for (let attempt = 0; pending && attempt < 5; ++attempt) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            if (link !== current) return;
            pending = showLed(await current.send("LEDGET"));
        }
    });
});
byId("rest").addEventListener("click", () => run(async () => {
    await link.send("REST");
    calibration = "rest";
    byId("calibration-status").textContent = "놓은 위치를 측정 중입니다. 모든 키를 놓으세요.";
}));
byId("bottom").addEventListener("click", () => {
    const index = selected;
    void run(async () => {
        await link.send(`BOTTOM ${index}`);
        calibration = "bottom";
        byId("calibration-status").textContent = `A${index} 키를 끝까지 누른 채 2초간 유지하세요.`;
    });
});
byId("save").addEventListener("click", () => run(async () => {
    await link.send("FLUSH");
    indicator("save-status", "장치에 저장됨", "ok");
    message(drafts.size ? "적용된 설정을 저장했습니다. 키에 표시된 변경은 아직 적용하지 않았습니다." : "장치에 저장했습니다.", "ok");
}));
renderKeyEditor();
