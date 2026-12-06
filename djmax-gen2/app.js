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
            new Option(`${productName}${permittedDevices.length > 1 ? ` (${index + 1})` : ""}`, index)));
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
// Firmware 0.7.8+: top and bottom deadzones (µm) in CFG and SET. Older firmware replies without them.
const deadzoneFields = ["top", "bottom"];
const rangeFields = [...distances, ...deadzoneFields];
const inputIds = { act: "act", down: "down", up: "up", top: "top-deadzone", bottom: "bottom-deadzone" };
// The firmware requires act >= top + topMargin and top + bottom + deadzoneMargin <= travel.
const topMargin = 50;
const deadzoneMargin = 200;
const ledFields = ["format", "pixels", "brightness"];
const presetButtons = Array.from(document.querySelectorAll("[data-preset]"));
const configs = [];
const drafts = new Map();
let link;
let ready = false;
let busy = false;
// Primary key: the travel bar, calibration and curve measurement use it. The rapid trigger view edits every key
// in `selection`, which always contains `selected`.
let selected = 0;
let selection = new Set([selected]);
let telemetry = null;
let calibration = null;
let ledSaved = null;
let firmwareVersion = null;
let hidBoot = false;
let deactivatingForUpdate = false;
let picoConnected = null;
let picoMonitor;
let fullCal = null;
let probeFlow = null;
let holdTracker = null;
// Raw sensor value of each key at rest, taken when REST ends and refined while a hold wait sees the key released.
const restRaws = [];
const fullStart = byId("full-start");
const fullRetry = byId("full-retry");
const fullSkip = byId("full-skip");
const fullCancel = byId("full-cancel");
const restTimeout = 6000;
const bottomTimeout = 6000;
const probeTimeout = 4000;
// A key counts as held once its raw is at least the threshold away from rest and the last holdWindow ms of
// samples stay within holdNoise counts without still growing. Measurements are sent only then.
const holdWindow = 300;
const holdNoise = 40;
const holdGrowth = 10;
const bottomThreshold = 200;
const probeThreshold = 60;
const probeMinThreshold = 15;
const pressTimeout = 15000;
const probePressTimeout = 30000;
// Switch presets offered in the select; adding a switch is one entry. exponent 0 = linear model.
const switchPresets = [
    { name: "기본 (선형, 3.5 mm)", travel: 3500, rest: 0, bottom: 0, exponent: 0 },
    { name: "Gateron Magnetic Jade Delta Light (3.5 mm, 120→700 G)", travel: 3500, rest: 120, bottom: 700, exponent: 30 }
];
const customExponent = 30;
const actuationMargin = 200;
// exponent 255 in the SWITCH reply: the measured 17-point table (depth at fraction k/16) is active.
const measuredExponent = 255;
const curvePoints = 17;
const fullFraction = 65536;
let switchProfile = null;
let travelRange = 3500;
// CURVE read-back { travel, values }; null when the firmware cannot measure curves (before 0.7.7).
let curveTable = null;

const keys = keyNames.map((name, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "keycap";
    button.style.gridColumn = keySlots[index];
    button.style.gridRow = index === 4 || index === 5 ? 2 : 1;
    button.setAttribute("aria-label", name);
    const label = document.createElement("span");
    label.textContent = name;
    const detail = document.createElement("small");
    const meter = document.createElement("progress");
    meter.max = 3500;
    meter.value = 0;
    meter.setAttribute("aria-hidden", "true");
    button.append(label, detail, meter);
    button.addEventListener("click", () => {
        if (document.body.dataset.view === "calibration") selectOnly(index);
        else if (!selection.has(index)) {
            selection.add(index);
            selected = index;
        } else if (selection.size > 1) {
            selection.delete(index);
            if (selected === index) selected = [...selection].at(-1);
        }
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

function calibrationText(text, tone = "idle") {
    const status = byId("calibration-status");
    status.textContent = text;
    status.dataset.tone = tone;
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

function selectOnly(index) {
    selected = index;
    selection = new Set([index]);
}

function selectedKeys() {
    return [...selection].sort((a, b) => a - b);
}

function hasDeadzones() {
    return configs[0]?.top !== undefined;
}

function editFields() {
    return hasDeadzones() ? ["enabled", ...rangeFields] : ["enabled", ...distances];
}

function effectiveKey(index) {
    return drafts.get(index) || configs[index] || defaultKey;
}

function sharedValue(list, field) {
    const value = effectiveKey(list[0])[field];
    return { value, mixed: list.some((index) => effectiveKey(index)[field] !== value) };
}

// Firmware range rules for a key's settings; "" when they are accepted.
function keyProblem(config) {
    if (config.top === undefined) return "";
    if (config.top + config.bottom + deadzoneMargin > travelRange) {
        return `상단과 하단 데드존의 합은 ${millimeters(travelRange - deadzoneMargin)} 이하여야 합니다.`;
    }
    if (config.act < config.top + topMargin) return `최초 작동점은 상단 데드존보다 ${millimeters(topMargin)} 이상 깊어야 합니다.`;
    if (config.act + actuationMargin > travelRange) return `최초 작동점은 ${millimeters(travelRange - actuationMargin)} 이하여야 합니다.`;
    return "";
}

function setCommand(index, config) {
    const values = [Number(config.enabled), config.act, config.down, config.up];
    if (config.top !== undefined) values.push(config.top, config.bottom);
    return `SET ${index} ${values.join(" ")}`;
}

// Readout only: average small telemetry jitter and show 0.01 mm steps; moves over 0.1 mm show at once.
let shownTravel = null;
let shownTravelKey = -1;
function steadyTravel(amount) {
    if (shownTravelKey !== selected || shownTravel === null || Math.abs(amount - shownTravel) > 100) shownTravel = amount;
    else shownTravel += (amount - shownTravel) * 0.3;
    shownTravelKey = selected;
    return Math.round(shownTravel / 10) * 10;
}

function renderTravel() {
    const amount = steadyTravel(telemetry?.positions[selected] || 0);
    const calibrated = Boolean(configs[selected]?.span);
    const valid = telemetry && (telemetry.valid & (1 << selected));
    const readable = calibrated && valid && !telemetry.rest && !telemetry.bottom;
    if (byId("selected-travel").value !== (readable ? amount : 0)) byId("selected-travel").value = readable ? amount : 0;
    const value = readable ? millimeters(amount) : "— mm";
    if (byId("travel-value").textContent !== value) byId("travel-value").textContent = value;

    const config = effectiveKey(selected);
    const marker = byId("act-marker");
    marker.hidden = !readable;
    if (readable) marker.style.left = `${config.act * 100 / travelRange}%`;
    const zones = ready && hasDeadzones();
    byId("top-zone").hidden = byId("bottom-zone").hidden = !zones;
    if (zones) {
        byId("top-zone").style.width = `${Math.min(config.top * 100 / travelRange, 100)}%`;
        byId("bottom-zone").style.width = `${Math.min(config.bottom * 100 / travelRange, 100)}%`;
    }
    const note = !ready ? "연결 대기" : telemetry?.rest || telemetry?.bottom ? "측정 중" :
        !calibrated ? "끝점 보정 후 깊이 표시" : !valid ? "센서 신호 대기" :
        zones ? "보라색 표시 · 최초 작동점 · 빗금 · 데드존" : "보라색 표시 · 최초 작동점";
    if (byId("travel-note").textContent !== note) byId("travel-note").textContent = note;
}

function renderKeyEditor() {
    const list = selectedKeys();
    const multiple = list.length > 1;
    const names = (indexes) => indexes.map((index) => keyNames[index]).join(", ");
    const pending = list.filter((index) => drafts.has(index));
    const problems = new Map();
    for (const index of pending) {
        const problem = keyProblem(drafts.get(index));
        if (problem) problems.set(problem, [...(problems.get(problem) || []), index]);
    }
    const uncalibrated = list.filter((index) => !configs[index]?.span);
    byId("selected-name").textContent = keyNames[selected];
    byId("key-status").textContent = !ready ? "장치를 연결하면 선택한 키의 설정을 읽습니다." :
        problems.size ? [...problems].map(([problem, indexes]) => `${names(indexes)} · ${problem}`).join(" ") :
        pending.length ? (multiple ? `선택한 키 중 ${pending.length}개에 적용하지 않은 변경이 있습니다.` : "아직 적용하지 않은 변경이 있습니다.") :
        !uncalibrated.length ? (multiple ? "선택한 키 모두 끝점 보정 완료" : "끝점 보정 완료") :
        multiple ? `${names(uncalibrated)} 키는 보정 전이라 래피드 트리거를 켤 수 없습니다. 센서 보정에서 전체 보정을 마치세요.` :
        "센서 보정에서 전체 보정을 마치면 래피드 트리거를 켤 수 있습니다.";
    byId("key-status").dataset.tone = problems.size ? "error" : pending.length ? "pending" : "idle";
    // Uncalibrated keys cannot use rapid trigger, so the switch reflects the calibrated keys.
    const calibrated = list.filter((index) => configs[index]?.span);
    const enabled = sharedValue(calibrated.length ? calibrated : list, "enabled");
    byId("enabled").checked = !enabled.mixed && enabled.value;
    byId("enabled").indeterminate = enabled.mixed;
    const deadzones = hasDeadzones();
    byId("deadzones").hidden = !deadzones;
    for (const field of deadzones ? rangeFields : distances) {
        const id = inputIds[field];
        const { value, mixed } = sharedValue(list, field);
        const exact = byId(id + "-value");
        byId(id).value = mixed ? effectiveKey(selected)[field] : value;
        byId(id).closest(".slider").dataset.mixed = String(mixed);
        exact.required = !mixed;
        exact.placeholder = mixed ? "여러 값" : "";
        if (!mixed) displayRange(id, millimeters(value));
        else {
            if (document.activeElement !== exact) exact.value = "";
            byId(id).setAttribute("aria-valuetext", "여러 값");
        }
    }
    for (const button of presetButtons) {
        const preset = Number(button.dataset.preset);
        button.setAttribute("aria-pressed", String(list.every((index) => effectiveKey(index).down === preset && effectiveKey(index).up === preset)));
    }
    byId("apply-key").textContent = pending.length > 1 ? `키 설정 적용 · ${pending.length}개` : "키 설정 적용";
    byId("selection-summary").textContent = list.length === keyNames.length ? "모든 키 선택" :
        multiple ? `${list.length}개 선택 · ${names(list)}` : `${keyNames[selected]} 선택 · 다른 키를 누르면 함께 설정합니다.`;
    byId("select-all").disabled = list.length === keyNames.length;
    byId("select-none").disabled = !multiple;
    // The calibration view works on one key: only the primary key shows as selected there.
    const single = document.body.dataset.view === "calibration";
    keys.forEach(({ button, detail }, index) => {
        button.setAttribute("aria-pressed", String(single ? index === selected : selection.has(index)));
        button.dataset.draft = String(drafts.has(index));
        detail.textContent = configs[index]?.enabled ? "RT" : "";
    });
    renderTravel();
    updateControls();
}

// Applies the changed fields to every selected key; each key keeps its own values in the other fields.
function editKeys(changes) {
    const fields = editFields();
    for (const index of selection) {
        const saved = configs[index];
        if (!saved) continue;
        const draft = { ...(drafts.get(index) || Object.fromEntries(fields.map((field) => [field, saved[field]]))), ...changes };
        if (!saved.span) draft.enabled = saved.enabled;
        if (fields.some((field) => draft[field] !== saved[field])) drafts.set(index, draft);
        else drafts.delete(index);
    }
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
    byId("switch").hidden = !ready || !switchProfile;
    byId("switch-controls").disabled = disabled || calibrating;
    const target = switchTarget();
    byId("apply-switch").disabled = !switchProfile || !target || sameSwitch(target, switchProfile);
    byId("enabled").disabled = ![...selection].some((index) => configs[index]?.span);
    byId("bottom").disabled = !(telemetry?.valid & (1 << selected));
    byId("bottom-name").textContent = keyNames[selected];
    const flow = fullCal;
    fullStart.hidden = Boolean(flow);
    fullStart.disabled = disabled || calibrating;
    fullCancel.hidden = !flow;
    fullCancel.disabled = !flow || flow.cancelled;
    const choice = flow?.wait?.kind === "choice" ? flow.choice : null;
    fullRetry.hidden = fullSkip.hidden = !choice;
    if (choice) {
        fullRetry.textContent = choice.retry;
        fullSkip.textContent = choice.skip;
    }
    byId("full-progress-row").hidden = !flow;
    if (flow) {
        byId("full-progress").max = flow.keys.length;
        byId("full-progress").value = flow.results.size;
        byId("full-count").textContent = flow.key === null ? "놓은 위치" : `${flow.keys.indexOf(flow.key) + 1}/${flow.keys.length}`;
    }
    const probe = probeFlow;
    const probing = probe?.running === true;
    byId("probe").hidden = !ready || !curveTable;
    byId("probe-name").textContent = keyNames[probing ? probe.index : selected];
    byId("probe-depths").disabled = disabled || calibrating;
    byId("probe-start").hidden = Boolean(probe);
    byId("probe-start").disabled = disabled || calibrating;
    const probeChoice = probe?.wait?.kind === "choice" ? probe.choice : null;
    byId("probe-retry").hidden = byId("probe-skip").hidden = !probeChoice;
    if (probeChoice) {
        byId("probe-retry").textContent = probeChoice.retry;
        byId("probe-skip").textContent = probeChoice.skip;
    }
    byId("probe-apply").hidden = !probe?.table;
    byId("probe-apply").disabled = disabled || calibrating;
    byId("probe-cancel").hidden = !probe;
    byId("probe-cancel").disabled = busy;
    keys.forEach(({ button }, index) => {
        const current = String(flow?.key === index || (probing && probe.index === index));
        if (button.dataset.calibrating !== current) button.dataset.calibrating = current;
    });
    const apply = byId("apply-key");
    const pending = [...selection].filter((index) => drafts.has(index));
    apply.disabled = !pending.length || pending.some((index) => keyProblem(drafts.get(index)));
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
            message(errorText[error.message] || error.message, "error");
        }
    }
    finally { busy = false; updateControls(); }
}

const errorText = {
    "ERR RELEASE_KEYS": "모든 키를 놓고 보정이 끝난 뒤 다시 저장하세요.",
    "ERR CALIBRATING": "보정이 끝난 뒤 스위치 프리셋을 적용하세요.",
    "ERR ARG": "값이 허용 범위를 벗어났습니다.",
    "ERR RANGE_OR_UNCALIBRATED": "허용 범위를 벗어났거나 보정하지 않은 키입니다."
};

function sameSwitch(a, b) {
    return a.travel === b.travel && a.rest === b.rest && a.bottom === b.bottom && a.exponent === b.exponent;
}

function switchTarget() {
    const choice = byId("switch-preset").value;
    if (choice === "measured") return switchProfile?.exponent === measuredExponent ? switchProfile : null;
    if (choice !== "custom") return switchPresets[Number(choice)] || null;
    const [travel, rest, bottom] = ["switch-travel", "switch-rest", "switch-bottom"].map(byId);
    if (![travel, rest, bottom].every((field) => field.validity.valid)) return null;
    return { travel: Math.round(travel.valueAsNumber * 1000), rest: rest.valueAsNumber, bottom: bottom.valueAsNumber, exponent: customExponent };
}

function setTravel(travel) {
    travelRange = travel;
    const limit = travel - actuationMargin;
    byId("act").max = limit;
    byId("act-value").max = String(limit / 1000);
    byId("selected-travel").max = travel;
    for (const { meter } of keys) meter.max = travel;
    byId("travel-max").textContent = millimeters(travel);
}

function showSwitch(reply) {
    const fields = reply.split(" ");
    if (fields.length !== 5 || fields[0] !== "SWITCH") throw new Error("스위치 설정 응답을 읽지 못했습니다.");
    const [travel, rest, bottom, exponent] = fields.slice(1).map(Number);
    switchProfile = { travel, rest, bottom, exponent };
    const measured = exponent === measuredExponent;
    const measuredName = `측정 곡선 · ${millimeters(travel)}`;
    measuredOption.hidden = measuredOption.disabled = !measured;
    measuredOption.textContent = measured ? measuredName : "측정 곡선";
    const preset = switchPresets.findIndex((entry) => sameSwitch(entry, switchProfile));
    byId("switch-preset").value = measured ? "measured" : preset < 0 ? "custom" : String(preset);
    byId("switch-travel").value = (travel / 1000).toFixed(travel % 10 ? 3 : 2);
    if (exponent && !measured) {
        byId("switch-rest").value = rest;
        byId("switch-bottom").value = bottom;
    }
    checkSwitchFields();
    const model = exponent ? `${rest}→${bottom} G` : "선형";
    byId("switch-status").textContent = measured ? `현재: ${measuredName}` :
        preset < 0 ? `현재: 직접 입력 · ${millimeters(travel)} · ${model}` : `현재: ${switchPresets[preset].name}`;
    setTravel(travel);
}

function parseCurve(reply) {
    const fields = reply.split(" ");
    const values = fields.slice(1).map(Number);
    if (fields[0] !== "CURVE" || values.length !== curvePoints + 1 || !values.every(Number.isInteger)) {
        throw new Error("곡선 설정 응답을 읽지 못했습니다.");
    }
    return { travel: values[0], values: values.slice(1) };
}

// SWITCH and CURVE APPLY reply with the new switch. The firmware clamps every actuation point to the new travel,
// so the keys are read back. Returns false when the connection changed meanwhile.
async function switchApplied(current, reply) {
    showSwitch(reply);
    if (curveTable) curveTable = parseCurve(await current.send("CURVE"));
    for (let index = 0; index < keyNames.length; ++index) configs[index] = await readKey(current, index);
    if (link !== current) return false;
    const limit = switchProfile.travel - actuationMargin;
    for (const [index, draft] of drafts) {
        draft.act = Math.min(draft.act, limit);
        if (editFields().every((field) => draft[field] === configs[index][field])) drafts.delete(index);
    }
    indicator("save-status", "자동 저장 대기", "pending");
    renderKeyEditor();
    return true;
}

function checkSwitchFields() {
    const rest = byId("switch-rest");
    const bottom = byId("switch-bottom");
    bottom.setCustomValidity(rest.valueAsNumber >= bottom.valueAsNumber ? "바닥 자속은 초기 자속보다 커야 합니다." : "");
    byId("switch-custom").hidden = byId("switch-preset").value !== "custom";
}

async function readKey(device, index) {
    const fields = (await device.send(`GET ${index}`)).split(" ");
    // Firmware 0.7.8+ adds the top and bottom deadzones.
    if ((fields.length !== 7 && fields.length !== 9) || fields[0] !== "CFG" || Number(fields[1]) !== index) {
        throw new Error(`${keyNames[index]} 키 설정을 읽지 못했습니다.`);
    }
    const [enabled, act, down, up, span, top, bottom] = fields.slice(2).map(Number);
    const config = { enabled: enabled === 1, act, down, up, span };
    if (fields.length === 9) Object.assign(config, { top, bottom });
    return config;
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
        rest: fields[3] === "1", bottom: fields[4] === "1",
        raws: fields[8].split(",").map(Number), positions: fields[9].split(",").map(Number)
    };
    keys.forEach(({ button, meter }, index) => {
        const pressed = String(Boolean(telemetry.pressed & (1 << index)));
        const position = telemetry.positions[index] || 0;
        if (button.dataset.pressed !== pressed) button.dataset.pressed = pressed;
        if (meter.value !== position) meter.value = position;
    });
    if (telemetry.rest && !previous?.rest && !fullCal) calibrationText("놓은 위치를 측정 중입니다. 모든 키를 놓으세요.");
    if (!telemetry.rest && previous?.rest) {
        if (calibration === "rest") calibration = null;
        if (!fullCal) calibrationText("놓은 위치 측정 완료. 키를 선택해 끝점을 측정하세요.");
        telemetry.raws.forEach((raw, index) => { restRaws[index] = raw; });
    }
    const restWait = fullCal?.wait?.kind === "rest" ? fullCal.wait : null;
    if (restWait && telemetry.rest) restWait.seen = true;
    else if (restWait?.seen) restWait.settle({ type: "done", valid: telemetry.valid });
    if (holdTracker) feedHold(holdTracker, performance.now());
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
        if (!fullCal) calibrationText(`${keyNames[index]} 끝점 측정 완료. 래피드 트리거를 켤 수 있습니다.`, "ok");
        renderKeyEditor();
        if (fullCal?.key === index) flowNotify(fullCal, "bottom", { type: "done" });
    }
    if (fields[0] === "CAL_ERROR") {
        if (!fullCal) calibrationText("끝점 측정 실패. 키를 끝까지 누른 채 측정이 끝날 때까지 유지하세요.", "error");
        updateControls();
        if (fullCal?.key === Number(fields[1])) flowNotify(fullCal, "bottom", { type: "error" });
    }
    // Firmware 0.7.5+: REST_DONE <validMask> [fallbackMask]; older firmware is followed through telemetry.
    if (fields[0] === "REST_DONE" && fields.length >= 2) flowNotify(fullCal, "rest", { type: "done", valid: Number.parseInt(fields[1], 16) });
    // Firmware 0.7.7+: PROBE_DONE <key> <fraction> <noise> | PROBE_ERROR <key> HOLD_STILL, about 0.8 s after PROBE.
    // Firmware 0.7.9+ appends the raw average so the fraction can use the rest reading taken before the press.
    if (fields[0] === "PROBE_DONE" && (fields.length === 4 || fields.length === 5) && Number(fields[1]) === probeFlow?.index) {
        flowNotify(probeFlow, "probe", {
            type: "done", fraction: Number(fields[2]), noise: Number(fields[3]),
            average: fields.length === 5 ? Number(fields[4]) : null
        });
    }
    if (fields[0] === "PROBE_ERROR" && Number(fields[1]) === probeFlow?.index) flowNotify(probeFlow, "probe", { type: "error" });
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
    if (fullCal) {
        const flow = fullCal;
        fullCal = null;
        flow.wait?.settle({ type: "lost" });
    }
    if (probeFlow) {
        const flow = probeFlow;
        probeFlow = null;
        flow.wait?.settle({ type: "lost" });
    }
    holdTracker = null;
    restRaws.length = 0;
    curveTable = null;
    byId("probe-results").hidden = byId("probe-review").hidden = true;
    probeText(probeIdleText);
    telemetry = null;
    configs.length = 0;
    drafts.clear();
    ledSaved = null;
    for (const { button, meter } of keys) { button.dataset.pressed = "false"; meter.value = 0; }
    switchProfile = null;
    setTravel(3500);
    byId("switch-status").textContent = "현재 스위치 설정을 읽는 중입니다.";
    byId("format").value = "1";
    byId("pixels").value = "3";
    byId("brightness").value = "255";
    displayRange("brightness", "100%");
    byId("led-status").textContent = "LED 모듈 상태를 확인하려면 장치를 연결하세요.";
    calibrationText("모든 키에서 손을 떼고 전체 보정을 시작하세요.");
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
            message("장치 선택 창에서 컨트롤러를 선택하세요. 이전 펌웨어에서는 USB Serial로 표시될 수 있습니다.");
            try { [device] = await navigator.hid.requestDevice({ filters: [djmaxHidFilter] }); }
            catch (error) {
                if (error.name === "SecurityError" || error.name === "NotAllowedError") throw error;
                throw new Error("브라우저에서 HID 장치를 검색하지 못했습니다 · " + error.message);
            }
            void refreshDevices();
        }
        if (!device) {
            message("장치를 선택하지 않았습니다. 목록이 비어 있으면 USB를 다시 연결하세요.");
            return;
        }
        const current = new HidLink(device, (payload) => {
            if (link === current) onDeviceEvent(payload);
        }, (error) => {
            if (link === current) void disconnect(error.message, "error").catch((failure) => message(failure.message, "error"));
        });
        link = current;
        indicator("connection-state", "연결 중", "pending");
        message(`${productName} 연결 및 버전 확인 중…`);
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
            try { showSwitch(await current.send("SWITCH")); }
            catch (error) {
                // Firmware before 0.7.5 has a fixed switch model; the preset form stays hidden.
                if (error.message !== "ERR COMMAND") throw error;
            }
            if (switchProfile) {
                try { curveTable = parseCurve(await current.send("CURVE")); }
                catch (error) {
                    // Firmware before 0.7.7 cannot measure a curve; the measurement section stays hidden.
                    if (error.message !== "ERR COMMAND") throw error;
                }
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

byId("enabled").addEventListener("input", ({ target }) => editKeys({ enabled: target.checked }));
for (const field of rangeFields) {
    const range = byId(inputIds[field]);
    const exact = byId(inputIds[field] + "-value");
    range.addEventListener("input", () => editKeys({ [field]: Number(range.value) }));
    exact.addEventListener("input", () => {
        if (!exact.validity.valid || Number.isNaN(exact.valueAsNumber)) return;
        editKeys({ [field]: Math.round(exact.valueAsNumber * 1000) });
    });
}
for (const button of presetButtons) button.addEventListener("click", () => {
    const preset = Number(button.dataset.preset);
    editKeys({ down: preset, up: preset });
});
byId("select-all").addEventListener("click", () => {
    selection = new Set(keyNames.map((_, index) => index));
    renderKeyEditor();
});
byId("select-none").addEventListener("click", () => {
    selectOnly(selected);
    renderKeyEditor();
});
// Keycaps show the multi-key selection only in the rapid trigger view.
new MutationObserver(() => renderKeyEditor()).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });
// One SET per selected key with changes, in order; a failed key keeps its draft and the rest still apply.
byId("keys").addEventListener("submit", (event) => {
    event.preventDefault();
    const targets = selectedKeys().filter((index) => drafts.has(index)).map((index) => [index, drafts.get(index)]);
    if (!targets.length || targets.some(([, draft]) => keyProblem(draft))) return;
    void run(async () => {
        const current = link;
        const applied = [];
        const failed = [];
        for (const [index, draft] of targets) {
            try { await current.send(setCommand(index, draft)); }
            catch (error) {
                if (link !== current) return;
                failed.push(`${keyNames[index]} (${errorText[error.message] || error.message})`);
                continue;
            }
            if (link !== current) return;
            configs[index] = { ...configs[index], ...draft };
            drafts.delete(index);
            applied.push(keyNames[index]);
        }
        if (applied.length) indicator("save-status", "자동 저장 대기", "pending");
        const done = applied.length === 1 ? `${applied[0]} 키에 적용했습니다.` : `${applied.length}개 키에 적용했습니다.`;
        if (failed.length) message(`${applied.length ? done + " " : ""}적용 실패 · ${failed.join(", ")}`, "error");
        else message(`${done} 키를 놓으면 자동으로 저장합니다.`, "ok");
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
    calibrationText("놓은 위치를 측정 중입니다. 모든 키를 놓으세요.", "pending");
}));
byId("bottom").addEventListener("click", () => void calibrateKeys([selected], false));
byId("save").addEventListener("click", () => run(async () => {
    await link.send("FLUSH");
    indicator("save-status", "장치에 저장됨", "ok");
    message(drafts.size ? "적용된 설정을 저장했습니다. 키에 표시된 변경은 아직 적용하지 않았습니다." : "장치에 저장했습니다.", "ok");
}));

// Flows (calibration, curve measurement) wait for one thing at a time; device events, telemetry and buttons settle
// that wait, and results for a replaced or settled wait are ignored.
function flowWait(flow, kind, timeout = 0) {
    return new Promise((resolve) => {
        let timer = 0;
        const waiter = {
            kind, seen: false,
            settle(result) {
                if (flow.wait !== waiter) return;
                clearTimeout(timer);
                flow.wait = null;
                resolve(result);
                updateControls();
            }
        };
        if (timeout) timer = setTimeout(() => waiter.settle({ type: "timeout" }), timeout);
        flow.wait = waiter;
        updateControls();
    });
}

function flowNotify(flow, kind, result) {
    if (flow?.wait?.kind === kind) flow.wait.settle(result);
}

// Waits until key `index` is held still: first the key must rest (its raw near the rest raw, or, without one, a
// still window the firmware also reads as released), then it has to stay `threshold` counts from rest per the hold
// rule. show(state) gets "press", "release" and "pressing"; after the hold, "held" or "released" until stopHold().
function holdWait(flow, index, threshold, timeout, show) {
    const waiting = flowWait(flow, "hold", timeout);
    holdTracker = { flow, wait: flow.wait, index, threshold, show, rest: null, samples: [], state: null, measuring: false };
    // A key still held from the previous step asks for a release right away instead of flashing the press prompt.
    if (telemetry) feedHold(holdTracker, performance.now());
    if (holdTracker.state === null) holdShow(holdTracker, "press");
    return waiting;
}

function stopHold() {
    holdTracker = null;
}

function holdShow(tracker, state) {
    if (tracker.state === state) return;
    tracker.state = state;
    tracker.show(state);
}

function feedHold(tracker, now) {
    const { index, threshold, samples } = tracker;
    const raw = telemetry.raws[index];
    if (!Number.isFinite(raw)) return;
    const distance = (value) => Math.abs(value - tracker.rest);
    if (tracker.measuring) {
        holdShow(tracker, distance(raw) >= threshold ? "held" : "released");
        return;
    }
    if (tracker.wait !== tracker.flow.wait) return;
    samples.push({ time: now, raw });
    while (now - samples[0].time > holdWindow) samples.shift();
    let low = raw;
    let high = raw;
    let sum = 0;
    for (const sample of samples) {
        low = Math.min(low, sample.raw);
        high = Math.max(high, sample.raw);
        sum += sample.raw;
    }
    const still = now - samples[0].time >= holdWindow - 40 && high - low <= holdNoise;
    const average = Math.round(sum / samples.length);
    if (tracker.rest === null) {
        const known = restRaws[index];
        const tracked = configs[index]?.span && telemetry.valid & (1 << index);
        const position = telemetry.positions[index];
        if (known !== undefined && Math.abs(raw - known) < threshold) tracker.rest = known;
        else if (still && (tracked ? position < 300 : known === undefined)) tracker.rest = restRaws[index] = average;
        else if (known !== undefined || (tracked && position >= 300)) holdShow(tracker, "release");
        return;
    }
    if (distance(raw) < threshold) {
        // Follow slow drift while the key rests.
        if (still && Math.max(distance(low), distance(high)) < threshold / 2) tracker.rest = restRaws[index] = average;
        holdShow(tracker, "press");
        return;
    }
    const half = samples.length >> 1;
    let older = 0;
    let newer = 0;
    samples.forEach((sample, position) => {
        if (position < half) older += distance(sample.raw);
        else newer += distance(sample.raw);
    });
    const growing = half > 0 && newer / (samples.length - half) - older / half > holdGrowth;
    if (still && Math.min(distance(low), distance(high)) >= threshold && !growing) {
        tracker.measuring = true;
        holdShow(tracker, "held");
        tracker.wait.settle({ type: "held" });
        return;
    }
    holdShow(tracker, "pressing");
}

// Calibration: REST for every key (full calibration only), then BOTTOM for each key in order, sent as soon as the
// key is held still at the bottom. Cancelling stops after the measurement in progress; nothing is sent afterwards.
// The firmware saves the results by itself.
function calibrationStep(flow, index) {
    return flow.keys.length > 1 ? `(${flow.keys.indexOf(index) + 1}/${flow.keys.length}) ${keyNames[index]}` : keyNames[index];
}

async function fullChoose(flow, text, retry, skip) {
    flow.choice = { retry, skip };
    calibrationText(text, "error");
    return (await flowWait(flow, "choice")).type;
}

async function fullRest(flow) {
    for (;;) {
        flow.key = null;
        calibrationText("키에서 손을 떼세요. 놓은 위치를 측정하고 있습니다.", "pending");
        const finished = flowWait(flow, "rest", restTimeout);
        try { await flow.link.send("REST"); }
        catch (error) {
            flow.wait?.settle({ type: "error" });
            throw error;
        }
        const result = await finished;
        if (result.type === "lost") return null;
        if (result.type === "timeout") throw new Error("놓은 위치 측정이 끝나지 않았습니다. 연결을 확인하세요.");
        if (flow.cancelled) return null;
        const failed = keyNames.filter((_, index) => !(result.valid & (1 << index)));
        if (!failed.length) return result.valid;
        const choice = await fullChoose(flow, `${failed.join(", ")} 키의 놓은 위치를 측정하지 못했습니다. ` +
            "키를 건드렸거나 센서 문제일 수 있습니다. 모든 키에서 손을 떼고 다시 측정하세요.", "다시 측정", "실패한 키 빼고 계속");
        if (choice === "skip") return result.valid;
        if (choice !== "retry") return null;
    }
}

async function fullBottom(flow, index) {
    const step = calibrationStep(flow, index);
    const texts = {
        press: [`${step} 키를 끝까지 눌러 유지하세요.`, "pending"],
        release: [`${step} 키에서 손을 뗀 뒤 다시 끝까지 누르세요.`, "pending"],
        pressing: [`${step} 누르는 중… 끝까지 누른 채 움직이지 마세요.`, "pending"],
        held: [`${step} 유지하세요 · 측정 중…`, "pending"],
        released: [`${step} 키를 놓지 마세요. 측정이 끝날 때까지 유지하세요.`, "error"]
    };
    try {
        const held = await holdWait(flow, index, bottomThreshold, pressTimeout, (state) => calibrationText(...texts[state]));
        if (held.type === "timeout") return { reason: `${pressTimeout / 1000}초 안에 누르지 않음` };
        if (held.type !== "held") return { stop: held.type };
        const finished = flowWait(flow, "bottom", bottomTimeout);
        try { await flow.link.send(`BOTTOM ${index}`); }
        catch (error) {
            flow.wait?.settle({ type: "error" });
            if (link !== flow.link) return { stop: "lost" };
            return { reason: error.message === "ERR NOT_READY" ? "센서 준비 안 됨" : error.message };
        }
        const result = await finished;
        if (result.type === "lost") return { stop: "lost" };
        if (result.type === "done") return { ok: true };
        return { reason: result.type === "timeout" ? "응답 없음" : "끝까지 누른 채 유지하지 않음" };
    } finally { stopHold(); }
}

async function fullSteps(flow) {
    const valid = flow.rest ? await fullRest(flow) : telemetry?.valid ?? 0;
    if (valid === null) return "stopped";
    for (const index of flow.keys) {
        if (!(valid & (1 << index))) {
            flow.results.set(index, flow.rest ? "놓은 위치 측정 실패" : "센서 신호 없음");
            continue;
        }
        flow.key = index;
        selectOnly(index);
        renderKeyEditor();
        for (;;) {
            const result = await fullBottom(flow, index);
            if (result.stop) return "stopped";
            if (result.ok) {
                flow.results.set(index, true);
                break;
            }
            if (flow.cancelled) {
                flow.results.set(index, result.reason);
                return "stopped";
            }
            const choice = await fullChoose(flow, `${calibrationStep(flow, index)} 끝점 측정 실패 · ${result.reason}. ` +
                "다시 시도를 누르고 키를 끝까지 누른 채 움직이지 마세요.", "다시 시도", "이 키 건너뛰기");
            if (choice !== "retry") {
                flow.results.set(index, result.reason);
                if (choice === "skip") break;
                return "stopped";
            }
        }
        if (flow.cancelled) return "stopped";
    }
    return "done";
}

function keySummary(flow, outcome) {
    const name = keyNames[flow.keys[0]];
    const result = flow.results.get(flow.keys[0]);
    if (outcome instanceof Error) return [`${name} 보정 중단 · ${outcome.message}`, "error"];
    if (result === true) return [`${name} 끝점 보정 완료. 보정 값은 자동으로 저장됩니다.`, "ok"];
    if (result) return [`${name} 끝점 보정 실패 · ${result}`, "error"];
    return [`${name} 보정을 취소했습니다.`, "pending"];
}

function fullSummary(flow, outcome) {
    if (flow.keys.length === 1) {
        const [text, tone] = keySummary(flow, outcome);
        calibrationText(text, tone);
        message(text, tone);
        return;
    }
    const succeeded = [];
    const failed = [];
    const list = byId("full-results");
    list.replaceChildren(...keyNames.map((name, index) => {
        const result = flow.results.get(index);
        const item = document.createElement("li");
        const label = document.createElement("b");
        label.textContent = name;
        item.append(label, result === true ? "성공" : result ? `실패 · ${result}` : "진행 안 함");
        item.dataset.tone = result === true ? "ok" : result ? "error" : "idle";
        if (result === true) succeeded.push(name);
        else if (result) failed.push(name);
        return item;
    }));
    list.hidden = false;
    const counts = `성공 ${succeeded.length}개${failed.length ? ` · 실패: ${failed.join(", ")}` : ""}`;
    let text;
    let tone;
    if (outcome instanceof Error) {
        text = `전체 보정 중단 · ${outcome.message} · ${counts}`;
        tone = "error";
    } else if (outcome !== "done") {
        text = `전체 보정을 취소했습니다 · ${counts}`;
        tone = "pending";
    } else if (failed.length) {
        text = `전체 보정 완료 · ${counts} · 실패한 키는 다시 전체 보정하거나 개별 보정하세요.`;
        tone = "error";
    } else {
        text = `전체 보정 완료 · ${keyNames.length}개 키 모두 성공. 보정 값은 자동으로 저장됩니다.`;
        tone = "ok";
    }
    calibrationText(text, tone);
    message(text, tone);
}

// keyList: keys to calibrate in order; rest: measure the rest position of every key first (full calibration).
async function calibrateKeys(keyList, rest) {
    if (!ready || busy || fullCal || calibration || telemetry?.rest || telemetry?.bottom) return;
    const current = link;
    const flow = { link: current, keys: keyList, rest, key: null, cancelled: false, wait: null, choice: null, results: new Map() };
    fullCal = flow;
    calibration = "full";
    byId("full-results").hidden = true;
    message(rest ? "전체 보정 중입니다. 화면 안내를 따르세요." : `${keyNames[keyList[0]]} 키를 보정 중입니다. 화면 안내를 따르세요.`, "pending");
    let outcome;
    try { outcome = await fullSteps(flow); }
    catch (error) { outcome = error; }
    if (fullCal !== flow || link !== current) return;
    fullCal = null;
    calibration = null;
    fullSummary(flow, outcome);
    renderKeyEditor();
}

fullStart.addEventListener("click", () => void calibrateKeys(keyNames.map((_, index) => index), true));
fullRetry.addEventListener("click", () => flowNotify(fullCal, "choice", { type: "retry" }));
fullSkip.addEventListener("click", () => flowNotify(fullCal, "choice", { type: "skip" }));
fullCancel.addEventListener("click", () => {
    const flow = fullCal;
    if (!flow || flow.cancelled) return;
    flow.cancelled = true;
    const kind = flow.wait?.kind;
    if (kind === "choice" || kind === "hold") flow.wait.settle({ type: "cancel" });
    else calibrationText("현재 측정이 끝나면 보정을 중단합니다.", "pending");
    updateControls();
});

// Curve measurement (firmware 0.7.7+): the selected calibrated key is pressed onto thickness gauges and PROBE
// reports its travel fraction at each depth. With the fixed endpoints (0 mm, 0) and (travel, 65536) the points
// become the 17-entry CURVE table (depth at fraction k/16), uploaded with CURVE chunks and CURVE APPLY.
const probeIdleText = "보정을 마친 키와 두께 게이지로 실제 스위치의 곡선을 측정합니다.";

function probeText(text, tone = "idle") {
    const status = byId("probe-status");
    status.textContent = text;
    status.dataset.tone = tone;
}

// Depths in µm, sorted and unique; null unless every value is a number above 0 and below the travel.
function parseDepths(text, travel) {
    const values = text.split(/[\s,]+/).filter(Boolean).map(Number);
    if (!values.length || values.some((value) => !Number.isFinite(value) || value <= 0 || value * 1000 >= travel)) return null;
    return [...new Set(values.map((value) => Math.round(value * 1000)))].sort((a, b) => a - b);
}

function curveFromProbes(points, travel) {
    const known = [
        { fraction: 0, depth: 0 },
        ...points.map(({ fraction, depth }) => ({ fraction: Math.min(Math.max(fraction, 0), fullFraction), depth }))
            .sort((a, b) => a.fraction - b.fraction),
        { fraction: fullFraction, depth: travel }
    ];
    const values = [];
    let segment = 0;
    for (let point = 0; point < curvePoints; ++point) {
        const fraction = point * fullFraction / (curvePoints - 1);
        while (segment < known.length - 2 && known[segment + 1].fraction < fraction) ++segment;
        const from = known[segment];
        const to = known[segment + 1];
        const width = to.fraction - from.fraction;
        const depth = width > 0 ? from.depth + (to.depth - from.depth) * (fraction - from.fraction) / width : to.depth;
        values.push(Math.round(depth));
    }
    values[0] = 0;
    values[curvePoints - 1] = travel;
    for (let point = 1; point < curvePoints; ++point) values[point] = Math.min(Math.max(values[point], values[point - 1]), travel);
    return values;
}

// Smallest rapid trigger distance (µm, rounded up to 0.01 mm) that stays above twice the worst measured noise.
function noiseAdvice(points, values, span) {
    let worst = 0;
    for (const { fraction, noise } of points) {
        const segment = Math.min(Math.max(Math.floor(fraction * (curvePoints - 1) / fullFraction), 0), curvePoints - 2);
        const slope = (values[segment + 1] - values[segment]) * (curvePoints - 1) / fullFraction;
        worst = Math.max(worst, noise * fullFraction / Math.abs(span) * slope);
    }
    return Math.ceil(worst * 2 / 10 - 1e-9) * 10;
}

function svgNode(name, attributes, text) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (text) node.textContent = text;
    return node;
}

function renderProbeChart(previous, values, travel, points) {
    const [width, height, left, right, top, bottom] = [320, 190, 34, 10, 10, 22];
    const range = Math.max(travel, previous?.travel || 0);
    const x = (depth) => (left + depth * (width - left - right) / range).toFixed(1);
    const y = (fraction) => (height - bottom - fraction * (height - top - bottom) / fullFraction).toFixed(1);
    const curve = (table, className) => svgNode("polyline", {
        class: className,
        points: table.map((depth, point) => `${x(depth)},${y(point * fullFraction / (curvePoints - 1))}`).join(" ")
    });
    const parts = [];
    for (const share of [0, .5, 1]) {
        const level = y(share * fullFraction);
        parts.push(svgNode("line", { class: "grid", x1: left, x2: width - right, y1: level, y2: level }),
            svgNode("text", { x: left - 5, y: Number(level) + 3, "text-anchor": "end" }, `${share * 100}%`));
    }
    for (let mm = 0; mm * 1000 <= range; ++mm) {
        const at = x(mm * 1000);
        parts.push(svgNode("line", { class: "grid", x1: at, x2: at, y1: top, y2: height - bottom }),
            svgNode("text", { x: at, y: height - bottom + 14, "text-anchor": "middle" }, `${mm} mm`));
    }
    if (previous) parts.push(curve(previous.values, "previous"));
    parts.push(curve(values, "measured"));
    for (const { depth, fraction } of points) {
        parts.push(svgNode("circle", { class: "point", cx: x(depth), cy: y(Math.min(Math.max(fraction, 0), fullFraction)), r: 3.5 }));
    }
    const chart = byId("probe-chart");
    chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
    chart.replaceChildren(...parts);
}

function renderProbeResults(flow) {
    const rows = flow.depths.filter((depth) => flow.results.has(depth)).map((depth) => {
        const result = flow.results.get(depth);
        const row = document.createElement("tr");
        const cells = result ? [millimeters(depth), `${(result.fraction * 100 / fullFraction).toFixed(1)}%`,
            result.change === null ? "—" : String(result.change), String(result.noise)] :
            [millimeters(depth), "건너뜀", "—", "—"];
        row.append(...cells.map((text) => {
            const cell = document.createElement("td");
            cell.textContent = text;
            return cell;
        }));
        return row;
    });
    byId("probe-rows").replaceChildren(...rows);
    byId("probe-results").hidden = !rows.length;
}

// Sensor change (counts) the current curve expects at a depth. Hall sensors change least near the top, so the
// hold threshold for a depth is a quarter of it (a linear curve overestimates shallow depths).
function expectedChange(flow, depth) {
    const values = flow.previous.values;
    let point = 1;
    while (point < curvePoints - 1 && values[point] < depth) ++point;
    const from = values[point - 1];
    const to = values[point];
    const fraction = (point - 1 + (to > from ? (depth - from) / (to - from) : 1)) / (curvePoints - 1);
    return Math.abs(flow.span) * Math.min(Math.max(fraction, 0), 1);
}

async function probeChoose(flow, text, retry, skip) {
    flow.choice = { retry, skip };
    probeText(text, "error");
    return (await flowWait(flow, "choice")).type;
}

async function probeOnce(flow, depth, position) {
    const step = `(${position + 1}/${flow.depths.length}) ${millimeters(depth)}`;
    const texts = {
        press: [`${step} 게이지를 끼우고 끝까지 눌러 유지하세요.`, "pending"],
        release: [`${step} 키에서 손을 떼고 게이지를 끼운 뒤 다시 끝까지 누르세요.`, "pending"],
        pressing: [`${step} 누르는 중… 게이지에 닿은 채 움직이지 마세요.`, "pending"],
        held: [`${step} 유지하세요 · 측정 중…`, "pending"],
        released: [`${step} 키를 놓지 마세요. 측정이 끝날 때까지 유지하세요.`, "error"]
    };
    // Shallow depths change the sensor only a little, so a fixed threshold would never see them held.
    const threshold = Math.round(Math.min(probeThreshold, Math.max(probeMinThreshold, expectedChange(flow, depth) / 4)));
    try {
        const held = await holdWait(flow, flow.index, threshold, probePressTimeout, (state) => probeText(...texts[state]));
        if (held.type === "timeout") return { reason: `${probePressTimeout / 1000}초 안에 누르지 않음` };
        if (held.type !== "held") return { stop: held.type };
        const rest = holdTracker.rest;
        const finished = flowWait(flow, "probe", probeTimeout);
        try { await flow.link.send(`PROBE ${flow.index}`); }
        catch (error) {
            flow.wait?.settle({ type: "error" });
            if (link !== flow.link) return { stop: "lost" };
            return { reason: error.message === "ERR NOT_READY" ? "센서 준비 안 됨" : error.message };
        }
        const result = await finished;
        if (result.type === "done") {
            if (result.average === null) return { fraction: result.fraction, noise: result.noise, change: null };
            // Measure from the rest reading taken just before this press, not the firmware's drifting baseline.
            const change = result.average - rest;
            return { fraction: Math.round(change * fullFraction / flow.span), noise: result.noise, change: Math.abs(change) };
        }
        if (result.type === "timeout") return { reason: "응답 없음" };
        if (result.type === "error") return { reason: "측정 중 키가 움직임" };
        return { stop: result.type };
    } finally { stopHold(); }
}

async function probeSteps(flow) {
    for (const [position, depth] of flow.depths.entries()) {
        for (;;) {
            if (flow.cancelled) return false;
            const result = await probeOnce(flow, depth, position);
            if (result.stop) return false;
            if (!result.reason) {
                flow.results.set(depth, result);
                break;
            }
            const choice = await probeChoose(flow, `${millimeters(depth)} 측정 실패 · ${result.reason}. ` +
                "다시 측정을 누르고 게이지에 닿을 때까지 누른 채 움직이지 마세요.", "다시 측정", "이 깊이 건너뛰기");
            if (choice === "skip") {
                flow.results.set(depth, null);
                break;
            }
            if (choice !== "retry") return false;
        }
        renderProbeResults(flow);
    }
    return true;
}

async function probeMeasure() {
    if (!ready || busy || fullCal || probeFlow || calibration || telemetry?.rest || telemetry?.bottom || !curveTable) return;
    const index = selected;
    const travel = curveTable.travel;
    if (!configs[index]?.span) {
        probeText(`${keyNames[index]} 키는 아직 보정하지 않았습니다. 먼저 전체 보정을 하세요.`, "error");
        return;
    }
    if (!(telemetry?.valid & (1 << index))) {
        probeText(`${keyNames[index]} 키의 센서 신호가 없습니다. 먼저 전체 보정을 하세요.`, "error");
        return;
    }
    const depths = parseDepths(byId("probe-depths").value, travel);
    if (!depths) {
        probeText(`깊이는 0보다 크고 이동 거리 ${millimeters(travel)}보다 작은 mm 값을 쉼표로 구분해 입력하세요.`, "error");
        return;
    }
    const flow = {
        link, index, travel, depths, span: configs[index].span, previous: curveTable, results: new Map(),
        table: null, running: true, cancelled: false, wait: null, choice: null
    };
    probeFlow = flow;
    calibration = "probe";
    byId("probe-results").hidden = byId("probe-review").hidden = true;
    message("곡선을 측정 중입니다. 화면 안내를 따르세요.", "pending");
    renderKeyEditor();
    let outcome;
    try { outcome = await probeSteps(flow); }
    catch (error) { outcome = error; }
    if (probeFlow !== flow || link !== flow.link) return;
    flow.running = false;
    calibration = null;
    const points = [...flow.results].filter(([, result]) => result).map(([depth, result]) => ({ depth, ...result }));
    if (outcome !== true || !points.length) {
        probeFlow = null;
        byId("probe-results").hidden = true;
        const [text, tone] = outcome instanceof Error ? [`곡선 측정 중단 · ${outcome.message}`, "error"] :
            outcome ? ["측정한 깊이가 없어 곡선을 만들지 않았습니다.", "error"] : ["곡선 측정을 취소했습니다. 장치의 곡선은 바뀌지 않았습니다.", "pending"];
        probeText(text, tone);
        message(text, tone);
    } else {
        flow.table = curveFromProbes(points, flow.travel);
        renderProbeChart(flow.previous, flow.table, flow.travel, points);
        const advice = noiseAdvice(points, flow.table, flow.span);
        byId("probe-advice").textContent = `노이즈 기준 권장 최소 RT 감도 ≈ ${(advice / 1000).toFixed(2)} mm`;
        byId("probe-review").hidden = false;
        probeText(`측정 완료 · ${points.length}개 깊이. 그래프를 확인한 뒤 측정 곡선 적용을 누르세요.`, "ok");
        message("곡선 측정을 마쳤습니다. 결과를 확인하고 적용하세요.", "ok");
    }
    renderKeyEditor();
}

function probeApply() {
    const flow = probeFlow;
    if (!flow?.table || flow.running) return;
    void run(async () => {
        const current = link;
        try {
            for (let start = 0; start < curvePoints; start += 5) {
                const chunk = flow.table.slice(start, start + 5);
                const staged = await current.send(`CURVE ${start} ${chunk.join(" ")}`);
                if (staged !== `CURVE STAGED ${start} ${chunk.length}`) throw new Error("곡선 전송 응답을 확인하지 못했습니다.");
            }
            const reply = await current.send(`CURVE APPLY ${flow.travel}`);
            if (link !== current || !(await switchApplied(current, reply))) return;
        } catch (error) {
            if (link === current) probeText(`측정 곡선 적용 실패 · ${errorText[error.message] || error.message}`, "error");
            throw error;
        }
        if (probeFlow === flow) probeFlow = null;
        probeText(`측정 곡선을 적용했습니다 · ${millimeters(flow.travel)}.`, "ok");
        message("측정 곡선을 적용했습니다.", "ok");
    });
}

byId("probe-start").addEventListener("click", () => void probeMeasure());
byId("probe-retry").addEventListener("click", () => flowNotify(probeFlow, "choice", { type: "retry" }));
byId("probe-skip").addEventListener("click", () => flowNotify(probeFlow, "choice", { type: "skip" }));
byId("probe-apply").addEventListener("click", probeApply);
byId("probe-cancel").addEventListener("click", () => {
    const flow = probeFlow;
    if (!flow) return;
    if (flow.running) {
        // PROBE only reads the sensor, so the measurement stops at once.
        flow.cancelled = true;
        flow.wait?.settle({ type: "cancel" });
        return;
    }
    probeFlow = null;
    byId("probe-results").hidden = byId("probe-review").hidden = true;
    probeText("측정 결과를 적용하지 않았습니다. 장치의 곡선은 바뀌지 않았습니다.");
    updateControls();
});
// Enter in the depth list must not submit the switch preset form around it.
byId("probe-depths").addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault();
});

const measuredOption = new Option("측정 곡선", "measured");
measuredOption.hidden = measuredOption.disabled = true;
byId("switch-preset").append(...switchPresets.map(({ name }, index) => new Option(name, index)), measuredOption, new Option("직접 입력", "custom"));
for (const id of ["switch-preset", "switch-travel", "switch-rest", "switch-bottom"]) byId(id).addEventListener("input", () => {
    checkSwitchFields();
    updateControls();
});
byId("switch").addEventListener("submit", (event) => {
    event.preventDefault();
    const target = switchTarget();
    if (!target || !switchProfile) return;
    void run(async () => {
        const current = link;
        const reply = await current.send(`SWITCH ${target.travel} ${target.rest} ${target.bottom} ${target.exponent}`);
        if (link !== current || !(await switchApplied(current, reply))) return;
        message("스위치 프리셋을 적용했습니다. 센서 보정에서 전체 보정을 다시 하는 것을 권장합니다.", "ok");
    });
});
renderKeyEditor();
