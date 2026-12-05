const byId = (id) => document.getElementById(id);
const connect = byId("connect");
const status = byId("status");
const controls = document.querySelectorAll("fieldset");
const key = byId("key");
const rt = byId("enabled");
const keyStatus = byId("key-status");
const readings = [];
const keys = ["L Shift", "A", "S", "D", "C", ",", "L", ";", "'", "R Shift"];
let link, ready = false, busy = false, span = 0, calibration = false;

keys.forEach((name, index) => {
    key.add(new Option(`A${index} · ${name}`, index));
    const reading = document.createElement("div");
    reading.className = "reading";
    const label = document.createElement("span");
    label.textContent = `A${index} · ${name}`;
    const bar = document.createElement("progress");
    bar.max = 3500;
    bar.value = 0;
    bar.setAttribute("aria-label", `A${index} 입력 깊이`);
    reading.append(label, bar);
    byId("live").append(reading);
    readings.push({ reading, bar });
});

function message(text) { status.textContent = text; }

function updateControls() {
    for (const fieldset of controls) fieldset.disabled = !ready || busy;
    rt.disabled = span === 0 || calibration;
    byId("rest").disabled = byId("bottom").disabled = byId("apply-key").disabled = calibration;
    byId("save").disabled = !ready || busy || calibration;
    connect.disabled = busy;
    connect.textContent = link ? "연결 해제" : "HID 장치 연결";
}

async function run(action) {
    if (busy) return;
    busy = true;
    updateControls();
    try { await action(); }
    catch (error) {
        if (error.name === "SecurityError" || error.name === "NotAllowedError") {
            message("브라우저가 장치 접근을 차단했습니다. Chrome 또는 Edge의 일반 탭에서 HTTPS나 localhost로 다시 여세요.");
        } else { message(error.message); }
    }
    finally { busy = false; updateControls(); }
}

async function readKey() {
    const [kind, index, enabled, act, down, up, storedSpan] = (await link.send(`GET ${key.value}`)).split(" ");
    if (kind !== "CFG" || index !== key.value) throw new Error("키 설정 응답을 읽지 못했습니다.");
    rt.checked = enabled === "1";
    byId("act").value = Number(act) / 1000;
    byId("down").value = Number(down) / 1000;
    byId("up").value = Number(up) / 1000;
    span = Number(storedSpan);
    keyStatus.textContent = span ? "끝점 보정 완료" : "RT를 켜려면 먼저 끝점을 보정하세요.";
}

function displayLed(payload) {
    const [kind, format, pixels, brightness, supported, applied, connected] = payload.split(" ");
    if (kind !== "LED") throw new Error("LED 설정 응답을 읽지 못했습니다.");
    byId("format").value = format;
    byId("pixels").value = pixels;
    byId("brightness").value = brightness;
    byId("led-status").textContent = connected !== "1" ? "Pico 2 연결 대기" :
        supported !== "1" ? "Pico 2 펌웨어 업데이트 필요" : applied === "1" ? "Pico 2 적용됨" : "Pico 2 적용 대기";
    return connected === "1" && supported === "1" && applied !== "1";
}

function onDeviceEvent(payload) {
    const fields = payload.split(" ");
    if (fields[0] === "T" && fields.length === 10) {
        const mask = Number.parseInt(fields[1], 16);
        const positions = fields[9].split(",");
        readings.forEach(({ reading, bar }, index) => {
            const pressed = String(Boolean(mask & (1 << index)));
            if (reading.dataset.pressed !== pressed) reading.dataset.pressed = pressed;
            if (bar.value !== Number(positions[index])) bar.value = Number(positions[index]) || 0;
        });
        const nextCalibration = fields[3] === "1" || fields[4] === "1";
        if (calibration !== nextCalibration) { calibration = nextCalibration; updateControls(); }
        const saved = byId("save-status");
        const text = { 0: "자동 저장 대기", 1: "장치에 저장됨", 2: "저장 실패" }[fields[7]];
        if (text && saved.textContent !== text) saved.textContent = text;
    }
    if (fields[0] === "CAL_DONE") {
        message(`A${fields[1]} 끝점 보정 완료`);
        if (!busy && fields[1] === key.value) void run(readKey);
    }
    if (fields[0] === "CAL_ERROR") message("끝점 보정 실패. 키를 끝까지 누른 상태로 다시 시도하세요.");
}

async function disconnect(text) {
    const old = link;
    link = null;
    ready = false;
    calibration = false;
    for (const { reading, bar } of readings) { reading.dataset.pressed = "false"; bar.value = 0; }
    for (const id of ["key-status", "led-status", "save-status"]) byId(id).textContent = "연결 대기";
    updateControls();
    try { if (old) await old.close(); }
    finally { message(text); }
}

connect.addEventListener("click", () => run(async () => {
    if (link) { await disconnect("연결 해제됨"); return; }
    if (!navigator.hid) {
        message("이 페이지에서 WebHID를 사용할 수 없습니다. Firefox라면 WebHID 확장과 데몬이 활성화됐는지 확인하세요.");
        return;
    }
    message("장치 선택 창에서 DJMAX 컨트롤러(USB Serial로 표시될 수 있음)를 선택하세요.");
    let devices;
    try { devices = await navigator.hid.requestDevice({ filters: [djmaxHidFilter] }); }
    catch (error) {
        if (error.name === "SecurityError" || error.name === "NotAllowedError") throw error;
        throw new Error("브라우저에서 HID 장치를 검색하지 못했습니다 · " + error.message);
    }
    const [device] = devices;
    if (!device) {
        message("장치를 선택하지 않았습니다. 목록이 비어 있으면 Teensy에 HID 펌웨어를 설치하고 USB를 다시 연결하세요.");
        return;
    }
    const current = new HidLink(device, onDeviceEvent, (error) => {
        if (link === current) void disconnect(error.message).catch((failure) => message(failure.message));
    });
    link = current;
    message(`${device.productName || "DJMAX HID"} 연결 및 펌웨어 확인 중…`);
    try {
        const version = await current.open();
        await readKey();
        displayLed(await current.send("LEDGET"));
        ready = true;
        message(`DJMAX GEN2 ${version} · USB HID 연결됨`);
    } catch (error) { await disconnect(error.message); }
}));

if (location.protocol === "file:") message("파일로 열었습니다. 장치 선택이 차단되면 Start_Web.cmd로 다시 여세요.");
else message("HID 펌웨어가 설치된 Teensy를 USB로 연결하세요.");

navigator.hid?.addEventListener("disconnect", ({ device }) => {
    if (link?.device === device) void disconnect("장치가 분리됐습니다.").catch((error) => message(error.message));
});
key.addEventListener("change", () => run(readKey));
byId("keys").addEventListener("submit", (event) => {
    event.preventDefault();
    void run(async () => {
        const values = ["act", "down", "up"].map((id) => Math.round(Number(byId(id).value) * 1000));
        await link.send(`SET ${key.value} ${Number(rt.checked)} ${values.join(" ")}`);
        message(`A${key.value} 키 설정 적용됨`);
    });
});
byId("led").addEventListener("submit", (event) => {
    event.preventDefault();
    void run(async () => {
        const values = ["format", "pixels", "brightness"].map((id) => byId(id).value);
        const current = link;
        let pending = displayLed(await current.send(`LEDSET ${values.join(" ")}`));
        for (let attempt = 0; pending && attempt < 5; ++attempt) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            if (link !== current) return;
            pending = displayLed(await current.send("LEDGET"));
        }
    });
});
byId("rest").addEventListener("click", () => run(async () => {
    await link.send("REST");
    message("기준값을 측정하는 동안 모든 키를 놓으세요.");
}));
byId("bottom").addEventListener("click", () => run(async () => {
    await link.send(`BOTTOM ${key.value}`);
    message("선택한 키를 끝까지 누르고 2초간 유지하세요.");
}));
byId("save").addEventListener("click", () => run(async () => {
    await link.send("FLUSH");
    message("장치에 저장했습니다.");
}));
