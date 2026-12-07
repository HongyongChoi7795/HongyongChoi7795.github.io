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
const keyNames = ["Track LS", "Track 1", "Track 2", "Track 3", "Track L", "Track R", "Track 4", "Track 5", "Track 6", "Track RS"];
// Keycaps show the track alone; keyNames stays in text and for screen readers.
const keyLabels = keyNames.map((name) => name.replace("Track ", ""));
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
// Built-in switch presets. exponent 0 = linear; otherwise the magnet field follows B ~ 1/z^(exponent/10) between
// the rest and bottom flux (the firmware model before 0.8.0). They become depth tables like measured curves.
const builtinSwitches = [
    { name: "기본 (선형, 3.5 mm)", travel: 3500, rest: 0, bottom: 0, exponent: 0 },
    { name: "Gateron Magnetic Jade Delta Light (3.5 mm, 120→700 G)", travel: 3500, rest: 120, bottom: 700, exponent: 30 }
];
const customExponent = 30;
const actuationMargin = 200;
const curvePoints = 17;
const fullFraction = 65536;
const slotCount = 4;
// Firmware 0.9.0+ keeps saved presets on the device: { count, max, available } from PRESETS, else null.
// 0.8.0 web pages kept them in this browser key; they move to the device on the next connection.
const legacyPresetKey = "djmax-gen2-switch-presets";
const presetNameBytes = 24;
let presetStorage = null;
// Firmware 0.10.0+: { active, count, available, names } of the device profiles, else null.
let profiles = null;
// Firmware 0.12.0+: HID usage each key sends in the active profile (0 = nothing), else null.
let keyMap = null;
// Row waiting for a key press in the keymap view: { index, code }, else null.
let keyCapture = null;
// Firmware 0.8.0+: switch slots { travel, points } (points: depth at Hall fraction k/16, k = 1..15, as a share of
// travel 0..255) and the slot of every key. slots is null for older firmware, which has one switch for all keys.
let slots = null;
let keySlot = keyNames.map(() => 0);

const keys = keyNames.map((name, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "keycap";
    button.style.gridColumn = keySlots[index];
    button.style.gridRow = index === 4 || index === 5 ? 2 : 1;
    button.setAttribute("aria-label", name);
    const label = document.createElement("span");
    label.textContent = keyLabels[index];
    const detail = document.createElement("small");
    const meter = document.createElement("progress");
    meter.max = 3500;
    meter.value = 0;
    meter.setAttribute("aria-hidden", "true");
    button.append(label, detail, meter);
    button.addEventListener("click", () => {
        const view = document.body.dataset.view;
        if (view === "keymap") {
            selectOnly(index);
            toggleCapture(index);
        } else if (view === "calibration") selectOnly(index);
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
function keyProblem(config, travel) {
    if (config.top === undefined) return "";
    if (config.top + config.bottom + deadzoneMargin > travel) {
        return `상단과 하단 데드존의 합은 ${millimeters(travel - deadzoneMargin)} 이하여야 합니다.`;
    }
    if (config.act < config.top + topMargin) return `최초 작동점은 상단 데드존보다 ${millimeters(topMargin)} 이상 깊어야 합니다.`;
    if (config.act + actuationMargin > travel) return `최초 작동점은 ${millimeters(travel - actuationMargin)} 이하여야 합니다.`;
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
    const travel = travelOf(selected);
    const marker = byId("act-marker");
    marker.hidden = !readable;
    if (readable) marker.style.left = `${config.act * 100 / travel}%`;
    const zones = ready && hasDeadzones();
    byId("top-zone").hidden = byId("bottom-zone").hidden = !zones;
    if (zones) {
        byId("top-zone").style.width = `${Math.min(config.top * 100 / travel, 100)}%`;
        byId("bottom-zone").style.width = `${Math.min(config.bottom * 100 / travel, 100)}%`;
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
        const problem = keyProblem(drafts.get(index), travelOf(index));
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
    // The calibration and keymap views work on one key: only the primary key shows as selected there.
    const view = document.body.dataset.view;
    const single = view === "calibration" || view === "keymap";
    keys.forEach(({ button, detail }, index) => {
        button.setAttribute("aria-pressed", String(single ? index === selected : selection.has(index)));
        button.dataset.draft = String(drafts.has(index));
        detail.textContent = view === "keymap" ? keycapUsage(index) : configs[index]?.enabled ? "RT" : "";
    });
    renderLimits();
    renderSwitch();
    renderProfiles();
    renderKeyMap();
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
    byId("switch-controls").disabled = disabled || calibrating || !slots;
    const target = switchTarget();
    byId("apply-switch").disabled = !slots || !target ||
        selectedKeys().every((index) => sameSlot(slots[keySlot[index]], target));
    const savable = savableSlot();
    const nameBytes = new TextEncoder().encode(byId("preset-name").value.trim()).length;
    byId("preset-save-row").hidden = !savable;
    byId("preset-save").disabled = !savable || !nameBytes || nameBytes > presetNameBytes || !presetStorage?.available ||
        presetStorage.count >= presetStorage.max;
    byId("preset-hint").textContent = !presetStorage ? "프리셋을 장치에 저장하려면 펌웨어를 0.9.0 이상으로 업데이트하세요." :
        !presetStorage.available ? "이 장치는 프리셋 저장 공간을 쓸 수 없습니다." :
        presetStorage.count >= presetStorage.max ? `프리셋이 가득 찼습니다 (${presetStorage.max}개). 쓰지 않는 프리셋을 삭제하세요.` :
        nameBytes > presetNameBytes ? "이름이 너무 깁니다. 한글은 8자, 영문은 24자까지입니다." :
        `장치에 저장됩니다 · ${presetStorage.count}/${presetStorage.max}`;
    const profileNameBytes = new TextEncoder().encode(byId("profile-name").value.trim()).length;
    byId("profile-controls").disabled = disabled || calibrating || !profiles;
    byId("profile-rename").disabled = !profiles || !profileNameBytes || profileNameBytes > presetNameBytes ||
        byId("profile-name").value.trim() === profiles.names[profiles.active];
    byId("profile-hint").textContent = profileNameBytes > presetNameBytes ? "이름이 너무 깁니다. 한글은 8자, 영문은 24자까지입니다." : "";
    byId("keymap-controls").disabled = disabled || calibrating || !keyMap;
    byId("keymap-reset").disabled = !keyMap || keyMap.every((usage, index) => usage === defaultUsages[index]);
    byId("keymap-default").disabled = !keyMap || keyMap[selected] === defaultUsages[selected];
    byId("keymap-none").disabled = !keyMap || keyMap[selected] === 0;
    const keyboardOff = disabled || calibrating || !keyMap;
    for (const { button } of keyboardKeys) button.disabled = keyboardOff;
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
    byId("probe").hidden = !ready || !slots;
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
    byId("probe-repeats").disabled = disabled || calibrating;
    byId("probe-cancel").hidden = !probe;
    byId("probe-cancel").disabled = busy;
    keys.forEach(({ button }, index) => {
        const current = String(flow?.key === index || (probing && probe.index === index));
        if (button.dataset.calibrating !== current) button.dataset.calibrating = current;
    });
    const apply = byId("apply-key");
    const pending = [...selection].filter((index) => drafts.has(index));
    apply.disabled = !pending.length || pending.some((index) => keyProblem(drafts.get(index), travelOf(index)));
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
    "ERR RANGE_OR_UNCALIBRATED": "허용 범위를 벗어났거나 보정하지 않은 키입니다.",
    "ERR FULL": "장치의 프리셋 저장 공간이 가득 찼습니다. 쓰지 않는 프리셋을 삭제하세요.",
    "ERR SAVE": "장치에 저장하지 못했습니다. 다시 시도하세요.",
    "ERR UNAVAILABLE": "이 장치는 프리셋 저장 공간을 쓸 수 없습니다."
};

function travelOf(index) {
    return slots ? slots[keySlot[index]].travel : 3500;
}

// Depth table (µm at Hall fraction k/16) of a built-in or custom model switch.
function modelValues({ travel, rest, bottom, exponent }) {
    const values = [];
    for (let k = 0; k < curvePoints; ++k) {
        if (!exponent) {
            values.push(Math.round(travel * k / (curvePoints - 1)));
            continue;
        }
        const n = exponent / 10;
        const r = Math.pow(rest / bottom, 1 / n);
        const zBottom = travel * r / (1 - r);
        const flux = rest + (bottom - rest) * k / (curvePoints - 1);
        const depth = travel + zBottom - zBottom * Math.pow(bottom / flux, 1 / n);
        values.push(Math.min(Math.max(Math.round(depth), 0), travel));
    }
    values[0] = 0;
    values[curvePoints - 1] = travel;
    return values;
}

// The firmware stores a curve as shares of travel; the same rounding as Rapid::slotShare and slotDepth.
function slotOf({ travel, values }) {
    return { travel, points: values.slice(1, curvePoints - 1).map((depth) => Math.floor((depth * 255 + Math.floor(travel / 2)) / travel)) };
}

function curveOfSlot(slot) {
    return { travel: slot.travel, values: [0, ...slot.points.map((share) => Math.floor((share * slot.travel + 127) / 255)), slot.travel] };
}

function sameSlot(a, b) {
    return a.travel === b.travel && a.points.every((point, index) => point === b.points[index]);
}

function hexOf(bytes) {
    return [...bytes].map((byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join("");
}

function bytesOf(hex) {
    return Uint8Array.from(hex.match(/../g) || [], (pair) => Number.parseInt(pair, 16));
}

function slotCommand(index, slot) {
    return `SLOT ${index} ${slot.travel} ${hexOf(slot.points)}`;
}

function parseSlot(reply, index) {
    const fields = reply.split(" ");
    const travel = Number(fields[2]);
    if (fields.length !== 4 || fields[0] !== "SLOT" || Number(fields[1]) !== index || !Number.isInteger(travel) ||
        !/^[0-9A-F]{30}$/.test(fields[3])) throw new Error("스위치 슬롯 응답을 읽지 못했습니다.");
    return { travel, points: [...bytesOf(fields[3])] };
}

function parseKeySlots(reply) {
    const fields = reply.split(" ");
    const values = fields.slice(1).map(Number);
    if (fields[0] !== "KEYSW" || values.length !== keyNames.length ||
        !values.every((value) => Number.isInteger(value) && value >= 0 && value < slotCount)) throw new Error("키별 스위치 응답을 읽지 못했습니다.");
    return values;
}

function parsePresetCount(reply) {
    const [kind, count, max, available] = reply.split(" ");
    if (kind !== "PRESETS" || !Number.isInteger(Number(count)) || !Number.isInteger(Number(max))) throw new Error("프리셋 응답을 읽지 못했습니다.");
    return { count: Number(count), max: Number(max), available: available === "1" };
}

// Device presets: { name, slot }.
let userSwitches = [];

async function readPresets(current) {
    presetStorage = parsePresetCount(await current.send("PRESETS"));
    const list = [];
    for (let index = 0; index < presetStorage.count; ++index) {
        const fields = (await current.send(`PGET ${index}`)).split(" ");
        if (fields.length !== 5 || fields[0] !== "PRESET" || Number(fields[1]) !== index || !/^[0-9A-F]{30}$/.test(fields[3]) ||
            !/^(?:[0-9A-F]{2})+$/.test(fields[4])) throw new Error("프리셋을 읽지 못했습니다.");
        list.push({ name: new TextDecoder().decode(bytesOf(fields[4])), slot: { travel: Number(fields[2]), points: [...bytesOf(fields[3])] } });
    }
    userSwitches = list;
}

// Name bytes are cut at a character boundary to the firmware's 24 bytes.
function nameData(name) {
    const bytes = [];
    for (const char of name) {
        const encoded = new TextEncoder().encode(char);
        if (bytes.length + encoded.length > presetNameBytes) break;
        bytes.push(...encoded);
    }
    return Uint8Array.from(bytes);
}

async function addPreset(current, name, slot) {
    const staged = await current.send(`PNEW ${slot.travel} ${hexOf(slot.points)}`);
    if (staged !== "PSTAGED 0") throw new Error("프리셋 전송 응답을 확인하지 못했습니다.");
    const bytes = nameData(name);
    for (let start = 0; start < bytes.length; start += 12) {
        const reply = await current.send(`PNAME ${hexOf(bytes.subarray(start, start + 12))}`);
        if (reply !== `PSTAGED ${Math.min(start + 12, bytes.length)}`) throw new Error("프리셋 이름 전송 응답을 확인하지 못했습니다.");
    }
    presetStorage = parsePresetCount(await current.send("PADD"));
}

// Presets saved by the 0.8.0 page in this browser move to the device once; returns how many were added.
async function moveBrowserPresets(current) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(legacyPresetKey) || "[]"); }
    catch { saved = []; }
    if (!Array.isArray(saved) || !saved.length || !presetStorage?.available) return 0;
    let moved = 0;
    for (const entry of saved) {
        const values = entry?.values;
        if (typeof entry?.name !== "string" || !entry.name.trim() || !Array.isArray(values) || values.length !== curvePoints) continue;
        const slot = slotOf({ travel: entry.travel, values });
        if (userSwitches.some((preset) => preset.name === entry.name && sameSlot(preset.slot, slot))) continue;
        if (presetStorage.count >= presetStorage.max) break;
        await addPreset(current, entry.name, slot);
        ++moved;
    }
    await readPresets(current);
    localStorage.removeItem(legacyPresetKey);
    return moved;
}

function parseProfiles(reply) {
    const [kind, active, count, available] = reply.split(" ").map((field, index) => index ? Number(field) : field);
    if (kind !== "PROFILES" || !Number.isInteger(active) || !Number.isInteger(count) || active >= count) throw new Error("프로필 응답을 읽지 못했습니다.");
    return { active, count, available: available === 1 };
}

async function readProfiles(current) {
    const state = parseProfiles(await current.send("PROFILES"));
    const names = [];
    for (let index = 0; index < state.count; ++index) {
        const fields = (await current.send(`PFGET ${index}`)).split(" ");
        if (fields.length !== 3 || fields[0] !== "PROFILE" || Number(fields[1]) !== index || !/^(?:[0-9A-F]{2})+$/.test(fields[2])) {
            throw new Error("프로필 이름을 읽지 못했습니다.");
        }
        names.push(new TextDecoder().decode(bytesOf(fields[2])));
    }
    profiles = { ...state, names };
}

function renderProfiles() {
    const state = byId("profile-state");
    state.hidden = !profiles;
    if (profiles) indicator("profile-state", profiles.names[profiles.active], "ok");
    const status = byId("profile-status");
    status.textContent = !ready ? "장치를 연결하면 프로필을 읽습니다." :
        !profiles ? "프로필을 쓰려면 업데이트에서 펌웨어를 0.10.0 이상으로 업데이트하세요." :
        !profiles.available ? "이 장치는 프로필 저장 공간을 쓸 수 없습니다." : "";
    status.hidden = !status.textContent;
    const list = byId("profile-list");
    const copyTarget = byId("profile-copy-target");
    if (!profiles) {
        list.replaceChildren();
        copyTarget.replaceChildren();
        return;
    }
    if (list.children.length !== profiles.count || [...list.children].some((row, index) => row.dataset.name !== profiles.names[index])) {
        list.replaceChildren(...profiles.names.map((name, index) => {
            const row = document.createElement("button");
            row.type = "button";
            row.dataset.name = name;
            const number = document.createElement("small");
            number.textContent = String(index + 1);
            const text = document.createElement("span");
            text.textContent = name;
            row.append(number, text);
            row.addEventListener("click", () => switchProfile(index));
            return row;
        }));
        const kept = copyTarget.value;
        copyTarget.replaceChildren(...profiles.names.map((name, index) => new Option(`${index + 1} · ${name}`, String(index))));
        if (kept) copyTarget.value = kept;
    }
    [...list.children].forEach((row, index) => row.setAttribute("aria-pressed", String(index === profiles.active)));
    for (const option of copyTarget.options) option.disabled = Number(option.value) === profiles.active;
    if (copyTarget.selectedOptions[0]?.disabled) copyTarget.value = String((profiles.active + 1) % profiles.count);
}

// Switches the device to the profile and loads its key settings, switches and LED setup into the page.
function switchProfile(target) {
    if (!profiles || busy || target === profiles.active) return;
    if (drafts.size && !confirm("적용하지 않은 키 설정 변경이 있습니다. 버리고 프로필을 전환할까요?")) return;
    void run(async () => {
        const current = link;
        profiles = { ...profiles, ...parseProfiles(await current.send(`PFSWITCH ${target}`)) };
        // Firmware 0.11.0+ keeps switch slots per profile; older firmware returns the shared ones unchanged.
        const read = [];
        if (slots) for (let index = 0; index < slotCount; ++index) read.push(parseSlot(await current.send(`SLOT ${index}`), index));
        const keySlots = slots ? parseKeySlots(await current.send("KEYSW")) : keySlot;
        // Firmware 0.12.0+ keeps key usages per profile.
        const map = keyMap ? parseKeyMap(await current.send("KEYMAP")) : null;
        const loaded = [];
        for (let index = 0; index < keyNames.length; ++index) loaded.push(await readKey(current, index));
        const led = await current.send("LEDGET");
        if (link !== current) return;
        if (slots) { slots = read; keySlot = keySlots; }
        if (keyMap) keyMap = map;
        keyCapture = null;
        loaded.forEach((config, index) => { configs[index] = config; });
        showLed(led);
        drafts.clear();
        // The new profile starts with only the primary key selected and the switch select showing its switch.
        selectOnly(selected);
        if (slots) {
            const choice = switchChoices().find((entry) => sameSlot(entry.slot, slots[keySlot[selected]]));
            if (choice) fillSwitchOptions(choice.value);
        }
        byId("profile-name").value = profiles.names[profiles.active];
        indicator("save-status", "자동 저장 대기", "pending");
        message(`'${profiles.names[target]}' 프로필로 전환했습니다.`, "ok");
        renderKeyEditor();
    });
}

// HID keyboard usages the device can send: { usage, code (KeyboardEvent.code, if a key types it), label, group }.
const usageTable = (() => {
    const list = [];
    const add = (group, usage, code, label) => list.push({ usage, code, label, group });
    for (let index = 0; index < 26; ++index) {
        const letter = String.fromCharCode(65 + index);
        add("문자·숫자", 0x04 + index, `Key${letter}`, letter);
    }
    for (let digit = 1; digit <= 10; ++digit) add("문자·숫자", 0x1d + digit, `Digit${digit % 10}`, String(digit % 10));
    [[0x28, "Enter", "Enter"], [0x29, "Escape", "Esc"], [0x2a, "Backspace", "Backspace"], [0x2b, "Tab", "Tab"],
        [0x2c, "Space", "Space"], [0x2d, "Minus", "-"], [0x2e, "Equal", "="], [0x2f, "BracketLeft", "["],
        [0x30, "BracketRight", "]"], [0x31, "Backslash", "\\"], [0x33, "Semicolon", ";"], [0x34, "Quote", "'"],
        [0x35, "Backquote", "`"], [0x36, "Comma", ","], [0x37, "Period", "."], [0x38, "Slash", "/"],
        [0x39, "CapsLock", "Caps Lock"], [0x64, "IntlBackslash", "\\ (ISO 자판)"], [0x65, "ContextMenu", "메뉴"]]
        .forEach(([usage, code, label]) => add("기호·편집", usage, code, label));
    for (let index = 0; index < 12; ++index) add("기능 키", 0x3a + index, `F${index + 1}`, `F${index + 1}`);
    for (let index = 0; index < 12; ++index) add("기능 키", 0x68 + index, `F${index + 13}`, `F${index + 13}`);
    [[0x46, "PrintScreen", "Print Screen"], [0x47, "ScrollLock", "Scroll Lock"], [0x48, "Pause", "Pause"],
        [0x49, "Insert", "Insert"], [0x4a, "Home", "Home"], [0x4b, "PageUp", "Page Up"], [0x4c, "Delete", "Delete"],
        [0x4d, "End", "End"], [0x4e, "PageDown", "Page Down"], [0x4f, "ArrowRight", "→"], [0x50, "ArrowLeft", "←"],
        [0x51, "ArrowDown", "↓"], [0x52, "ArrowUp", "↑"]]
        .forEach(([usage, code, label]) => add("이동", usage, code, label));
    add("숫자패드", 0x53, "NumLock", "Num Lock");
    [[0x54, "Divide", "/"], [0x55, "Multiply", "*"], [0x56, "Subtract", "-"], [0x57, "Add", "+"], [0x58, "Enter", "Enter"]]
        .forEach(([usage, code, label]) => add("숫자패드", usage, `Numpad${code}`, `Num ${label}`));
    for (let digit = 1; digit <= 10; ++digit) add("숫자패드", 0x58 + digit, `Numpad${digit % 10}`, `Num ${digit % 10}`);
    add("숫자패드", 0x63, "NumpadDecimal", "Num .");
    add("숫자패드", 0x67, "NumpadEqual", "Num =");
    ["Control", "Shift", "Alt", "Meta"].forEach((name, index) => {
        const label = name === "Control" ? "Ctrl" : name === "Meta" ? "Win" : name;
        add("조합 키", 0xe0 + index, `${name}Left`, `왼쪽 ${label}`);
        add("조합 키", 0xe4 + index, `${name}Right`, `오른쪽 ${label}`);
    });
    return list;
})();
const defaultUsages = [0xe1, 0x04, 0x16, 0x07, 0x06, 0x36, 0x0f, 0x33, 0x34, 0xe5];

function parseKeyMap(reply) {
    const [kind, ...fields] = reply.split(" ");
    const usages = fields.map(Number);
    if (kind !== "KEYMAP" || usages.length !== keyNames.length || !usages.every((usage) => Number.isInteger(usage) && usage >= 0 && usage <= 255)) {
        throw new Error("키 할당 응답을 읽지 못했습니다.");
    }
    return usages;
}

function usageLabel(usage) {
    if (!usage) return "없음";
    return usageTable.find((entry) => entry.usage === usage)?.label || `키 코드 0x${usage.toString(16).padStart(2, "0").toUpperCase()}`;
}

// Short form of a usage for the keycaps.
const keycapNames = {
    0x2a: "BkSp", 0x39: "Caps", 0x46: "PrtSc", 0x47: "ScrLk", 0x4b: "PgUp", 0x4e: "PgDn", 0x53: "NumLk", 0x64: "\\", 0x65: "Menu",
    0xe0: "L Ctrl", 0xe1: "L Shift", 0xe2: "L Alt", 0xe3: "L Win", 0xe4: "R Ctrl", 0xe5: "R Shift", 0xe6: "R Alt", 0xe7: "R Win"
};
function keycapUsage(index) {
    const usage = keyMap ? keyMap[index] : defaultUsages[index];
    return usage ? keycapNames[usage] || usageLabel(usage) : "—";
}

// On-screen keyboard (ANSI tenkeyless plus numpad) in key units: [usage, x, y, width, height, label]. Clicking a
// key assigns it to the selected track. Usages without a key on it are listed below the keyboard.
const keyboardLayout = (() => {
    const keys = [];
    const row = (y, x, ...entries) => {
        for (const entry of entries) {
            const [usage, width = 1, label] = Array.isArray(entry) ? entry : [entry];
            if (usage !== null) keys.push([usage, x, y, width, 1, label]);
            x += width;
        }
    };
    const letters = (text) => [...text].map((letter) => 0x04 + letter.charCodeAt(0) - 65);
    row(0, 0, 0x29, [null, 1], 0x3a, 0x3b, 0x3c, 0x3d, [null, .5], 0x3e, 0x3f, 0x40, 0x41, [null, .5], 0x42, 0x43, 0x44, 0x45,
        [null, .5], 0x46, 0x47, 0x48);
    row(1.25, 0, 0x35, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2d, 0x2e, [0x2a, 2, "Backspace"],
        [null, .5], 0x49, 0x4a, 0x4b, [null, .5], [0x53, 1, "Num"], [0x54, 1, "/"], [0x55, 1, "*"], [0x56, 1, "-"]);
    row(2.25, 0, [0x2b, 1.5], ...letters("QWERTYUIOP"), 0x2f, 0x30, [0x31, 1.5],
        [null, .5], 0x4c, 0x4d, 0x4e, [null, .5], [0x5f, 1, "7"], [0x60, 1, "8"], [0x61, 1, "9"]);
    row(3.25, 0, [0x39, 1.75, "Caps"], ...letters("ASDFGHJKL"), 0x33, 0x34, [0x28, 2.25],
        [null, 4], [0x5c, 1, "4"], [0x5d, 1, "5"], [0x5e, 1, "6"]);
    row(4.25, 0, [0xe1, 2.25, "Shift"], ...letters("ZXCVBNM"), 0x36, 0x37, 0x38, [0xe5, 2.75, "Shift"],
        [null, 1.5], 0x52, [null, 1.5], [0x59, 1, "1"], [0x5a, 1, "2"], [0x5b, 1, "3"]);
    row(5.25, 0, [0xe0, 1.25, "Ctrl"], [0xe3, 1.25, "Win"], [0xe2, 1.25, "Alt"], [0x2c, 6.25, "Space"], [0xe6, 1.25, "Alt"],
        [0xe7, 1.25, "Win"], [0x65, 1.25, "Menu"], [0xe4, 1.25, "Ctrl"], [null, .5], 0x50, 0x51, 0x4f, [null, .5], [0x62, 2, "0"], [0x63, 1, "."]);
    keys.push([0x57, 22, 2.25, 1, 2, "+"], [0x58, 22, 4.25, 1, 2, "Enter"]);
    return keys;
})();
const keyboardKeys = [];
(() => {
    const board = byId("keymap-keyboard");
    const place = (parent, usage, label) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "board-key";
        button.dataset.usage = String(usage);
        button.textContent = label ?? (keycapNames[usage] || usageLabel(usage));
        button.title = usageLabel(usage);
        button.setAttribute("aria-label", usageLabel(usage));
        const used = document.createElement("small");
        button.append(used);
        button.addEventListener("click", () => setUsage(selected, usage));
        parent.append(button);
        keyboardKeys.push({ button, used, usage });
        return button;
    };
    for (const [usage, x, y, width, height, label] of keyboardLayout) {
        const button = place(board, usage, label);
        button.style.gridColumn = `${x * 4 + 1} / span ${width * 4}`;
        button.style.gridRow = `${y * 4 + 1} / span ${height * 4}`;
    }
    const onBoard = new Set(keyboardLayout.map(([usage]) => usage));
    for (const entry of usageTable) if (!onBoard.has(entry.usage)) place(byId("keymap-extra"), entry.usage, entry.label);
})();

function setUsage(index, usage) {
    keyCapture = null;
    sendKeyMap(keyMap.map((value, key) => key === index ? usage : value));
}

// Clicking a keycap in the keymap view selects it and waits for the key to assign; clicking it again cancels.
function toggleCapture(index) {
    keyCapture = ready && keyMap && !busy && keyCapture?.index !== index ? { index, code: null } : null;
}

function renderKeyMap() {
    if (!ready || !keyMap || document.body.dataset.view !== "keymap") keyCapture = null;
    const status = byId("keymap-status");
    status.textContent = !ready ? "장치를 연결하면 키마다 보내는 키를 읽습니다." :
        !keyMap ? "키 할당을 바꾸려면 업데이트에서 펌웨어를 0.12.0 이상으로 업데이트하세요." :
        profiles ? `'${profiles.names[profiles.active]}' 프로필의 키 할당입니다.` : "장치의 키 할당입니다.";
    const usage = keyMap ? keyMap[selected] : defaultUsages[selected];
    byId("keymap-key").textContent = keyNames[selected];
    byId("keyboard-target").textContent = keyNames[selected];
    byId("keymap-value").textContent = usageLabel(usage);
    const capture = byId("keymap-capture");
    const waiting = keyCapture?.index === selected;
    capture.setAttribute("aria-pressed", String(waiting));
    capture.textContent = waiting ? "지정할 키를 누르세요 · Esc 취소" : "키를 눌러서 지정";
    byId("keymap-current").dataset.waiting = String(waiting);
    keys.forEach(({ button }, index) => { button.dataset.capturing = String(keyCapture?.index === index); });
    // The selected track's key is highlighted; keys other tracks send carry their track labels.
    const map = keyMap || defaultUsages;
    for (const { button, used, usage: key } of keyboardKeys) {
        button.setAttribute("aria-pressed", String(key === usage));
        used.textContent = map.flatMap((value, index) => value === key && index !== selected ? [keyLabels[index]] : []).join(" ");
    }
}

function sendKeyMap(next) {
    void run(async () => {
        const current = link;
        const reply = parseKeyMap(await current.send(`KEYMAP ${next.join(" ")}`));
        if (link !== current) return;
        keyMap = reply;
        message("키 할당을 저장했습니다.", "ok");
    }).finally(renderKeyEditor);
}

// While a key waits, the next key typed is taken on release (so the controller's own keys are up when it saves).
window.addEventListener("keydown", (event) => {
    if (!keyCapture) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.code === "Escape") {
        keyCapture = null;
        renderKeyEditor();
        return;
    }
    keyCapture.code = event.code;
}, true);
window.addEventListener("keyup", (event) => {
    if (!keyCapture || event.code !== keyCapture.code) return;
    event.preventDefault();
    event.stopPropagation();
    const { index } = keyCapture;
    const entry = usageTable.find((candidate) => candidate.code === event.code);
    if (!entry) {
        keyCapture = null;
        message("이 키는 장치에서 보낼 수 없습니다. 목록에서 고르세요.", "error");
        renderKeyEditor();
        return;
    }
    setUsage(index, entry.usage);
}, true);
byId("keymap-capture").addEventListener("click", () => {
    toggleCapture(selected);
    renderKeyEditor();
});
byId("keymap-none").addEventListener("click", () => setUsage(selected, 0));
byId("keymap-default").addEventListener("click", () => setUsage(selected, defaultUsages[selected]));
byId("keymap-reset").addEventListener("click", () => {
    keyCapture = null;
    sendKeyMap(defaultUsages);
});

// Every preset the select offers: { value, name, slot }.
function switchChoices() {
    return [
        ...builtinSwitches.map((entry, index) => ({ value: `builtin:${index}`, name: entry.name, slot: slotOf({ travel: entry.travel, values: modelValues(entry) }) })),
        ...userSwitches.map((entry, index) => ({ value: `user:${index}`, name: entry.name, slot: entry.slot }))
    ];
}

function switchName(slot) {
    return switchChoices().find((choice) => sameSlot(choice.slot, slot))?.name || `프리셋에 없는 곡선 · ${millimeters(slot.travel)}`;
}

function fillSwitchOptions(choice = byId("switch-preset").value) {
    const select = byId("switch-preset");
    select.replaceChildren(...switchChoices().map(({ value, name }) => new Option(name, value)), new Option("직접 입력", "custom"));
    select.value = [...select.options].some((option) => option.value === choice) ? choice : "builtin:0";
    checkSwitchFields();
}

// Slot form of the chosen preset or of the custom model; null while the custom fields are invalid.
function switchTarget() {
    const choice = byId("switch-preset").value;
    if (choice !== "custom") return switchChoices().find((entry) => entry.value === choice)?.slot || null;
    const [travel, rest, bottom] = ["switch-travel", "switch-rest", "switch-bottom"].map(byId);
    if (![travel, rest, bottom].every((field) => field.validity.valid)) return null;
    const model = { travel: Math.round(travel.valueAsNumber * 1000), rest: rest.valueAsNumber, bottom: bottom.valueAsNumber, exponent: customExponent };
    return slotOf({ travel: model.travel, values: modelValues(model) });
}

function checkSwitchFields() {
    const rest = byId("switch-rest");
    const bottom = byId("switch-bottom");
    bottom.setCustomValidity(rest.valueAsNumber >= bottom.valueAsNumber ? "바닥 자속은 초기 자속보다 커야 합니다." : "");
    byId("switch-custom").hidden = byId("switch-preset").value !== "custom";
    byId("preset-delete").hidden = !byId("switch-preset").value.startsWith("user:");
}

// A finished measurement, or the primary key's curve when no preset matches it, can be saved as a preset.
function savableSlot() {
    if (probeFlow?.table && !probeFlow.running) return slotOf({ travel: probeFlow.travel, values: probeFlow.table });
    if (!ready || !slots) return null;
    const slot = slots[keySlot[selected]];
    return switchChoices().some((choice) => sameSlot(choice.slot, slot)) ? null : slot;
}

// Slider limits follow the shortest travel among the selected keys.
function renderLimits() {
    const limit = Math.min(...selectedKeys().map(travelOf)) - actuationMargin;
    byId("act").max = limit;
    byId("act-value").max = String(limit / 1000);
    byId("selected-travel").max = travelOf(selected);
    byId("travel-max").textContent = millimeters(travelOf(selected));
    keys.forEach(({ meter }, index) => { meter.max = travelOf(index); });
}

function renderSwitch() {
    const status = byId("switch-status");
    if (!ready) status.textContent = "장치를 연결하면 키마다 쓰는 스위치를 읽습니다.";
    else if (!slots) status.textContent = "키마다 스위치를 고르려면 업데이트에서 펌웨어를 0.8.0 이상으로 업데이트하세요.";
    else {
        const groups = new Map();
        for (const index of selectedKeys()) {
            const name = switchName(slots[keySlot[index]]);
            groups.set(name, [...(groups.get(name) || []), keyNames[index]]);
        }
        status.textContent = groups.size === 1 ? `현재 · ${[...groups.keys()][0]}` :
            `현재 · ${[...groups].map(([name, names]) => `${names.join(", ")}: ${name}`).join(" / ")}`;
    }
    byId("probe-name").textContent = keyNames[probeFlow?.running ? probeFlow.index : selected];
}

// Gives every key in `list` the slot curve `target`: reuses a slot that already holds it, else rewrites a slot
// that only keys in `list` use, else an unused one. The firmware refits actuation points to the new travel.
async function assignSwitch(current, list, target) {
    const kept = new Set(keySlot.filter((slot, index) => !list.includes(index)));
    let slot = slots.findIndex((entry) => sameSlot(entry, target));
    if (slot < 0) {
        slot = list.map((index) => keySlot[index]).find((candidate) => !kept.has(candidate)) ??
            [...slots.keys()].find((candidate) => !kept.has(candidate)) ?? -1;
        if (slot < 0) throw new Error("스위치는 최대 4종류까지 함께 쓸 수 있습니다. 다른 키의 스위치를 먼저 맞추세요.");
        slots[slot] = parseSlot(await current.send(slotCommand(slot, target)), slot);
    }
    keySlot = parseKeySlots(await current.send(`KEYSW ${keySlot.map((value, index) => list.includes(index) ? slot : value).join(" ")}`));
    for (let index = 0; index < keyNames.length; ++index) configs[index] = await readKey(current, index);
    if (link !== current) return false;
    for (const [index, draft] of drafts) {
        draft.act = Math.min(draft.act, travelOf(index) - actuationMargin);
        if (editFields().every((field) => draft[field] === configs[index][field])) drafts.delete(index);
    }
    indicator("save-status", "자동 저장 대기", "pending");
    renderKeyEditor();
    return true;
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
    slots = null;
    keySlot = keyNames.map(() => 0);
    keyMap = null;
    keyCapture = null;
    userSwitches = [];
    presetStorage = null;
    profiles = null;
    fillSwitchOptions();
    byId("probe-results").hidden = byId("probe-review").hidden = true;
    probeText(probeIdleText);
    telemetry = null;
    configs.length = 0;
    drafts.clear();
    ledSaved = null;
    for (const { button, meter } of keys) { button.dataset.pressed = "false"; meter.value = 0; }
    byId("probe-name").textContent = keyNames[selected];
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
            try {
                const read = [];
                for (let index = 0; index < slotCount; ++index) read.push(parseSlot(await current.send(`SLOT ${index}`), index));
                keySlot = parseKeySlots(await current.send("KEYSW"));
                slots = read;
            } catch (error) {
                // Firmware before 0.8.0 has one switch for every key; the switch view asks for an update.
                if (error.message !== "ERR COMMAND") throw error;
            }
            let moved = 0;
            try {
                await readPresets(current);
                moved = await moveBrowserPresets(current);
            } catch (error) {
                // Firmware before 0.9.0 cannot store presets; only the built-in ones are offered.
                if (error.message !== "ERR COMMAND") throw error;
            }
            fillSwitchOptions();
            try {
                await readProfiles(current);
                byId("profile-name").value = profiles.names[profiles.active];
            } catch (error) {
                // Firmware before 0.10.0 has one set of key settings.
                if (error.message !== "ERR COMMAND") throw error;
            }
            try {
                keyMap = parseKeyMap(await current.send("KEYMAP"));
            } catch (error) {
                // Firmware before 0.12.0 sends the fixed default layout.
                if (error.message !== "ERR COMMAND") throw error;
            }
            for (let index = 0; index < keyNames.length; ++index) configs[index] = await readKey(current, index);
            showLed(await current.send("LEDGET"));
            ready = true;
            watchPico(current);
            indicator("connection-state", "USB HID 연결됨", "ok");
            message(`펌웨어 ${firmwareVersion} · 키를 선택해 설정을 시작하세요.` +
                (moved ? ` 이 브라우저에 있던 스위치 프리셋 ${moved}개를 장치로 옮겼습니다.` : ""));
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
    if (!targets.length || targets.some(([index, draft]) => keyProblem(draft, travelOf(index)))) return;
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
        const percent = (fraction) => `${(fraction * 100 / fullFraction).toFixed(1)}%`;
        const cells = result ? [millimeters(depth), percent(result.fraction), percent(result.spread),
            result.change === null ? "—" : String(result.change), String(result.noise)] :
            [millimeters(depth), "건너뜀", "—", "—", "—"];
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

// Average of the presses at one depth; spread is the largest difference between them.
function combineRounds(rounds) {
    const fractions = rounds.map(({ fraction }) => fraction);
    const changes = rounds.map(({ change }) => change);
    return {
        fraction: Math.round(fractions.reduce((sum, value) => sum + value, 0) / rounds.length),
        spread: Math.max(...fractions) - Math.min(...fractions),
        noise: Math.max(...rounds.map(({ noise }) => noise)),
        change: changes.includes(null) ? null : Math.round(changes.reduce((sum, value) => sum + value, 0) / rounds.length)
    };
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

async function probeOnce(flow, depth, position, round) {
    const step = `(${position + 1}/${flow.depths.length}) ${millimeters(depth)}` +
        (flow.repeats > 1 ? ` · ${round + 1}/${flow.repeats}회` : "");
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
        const rounds = [];
        while (rounds.length < flow.repeats) {
            if (flow.cancelled) return false;
            const result = await probeOnce(flow, depth, position, rounds.length);
            if (result.stop) return false;
            if (!result.reason) {
                rounds.push(result);
                continue;
            }
            const choice = await probeChoose(flow, `${millimeters(depth)} 측정 실패 · ${result.reason}. ` +
                "다시 측정을 누르고 게이지에 닿을 때까지 누른 채 움직이지 마세요.", "다시 측정", "이 깊이 건너뛰기");
            if (choice === "skip") break;
            if (choice !== "retry") return false;
        }
        flow.results.set(depth, rounds.length === flow.repeats ? combineRounds(rounds) : null);
        renderProbeResults(flow);
    }
    return true;
}

async function probeMeasure() {
    if (!ready || busy || fullCal || probeFlow || calibration || telemetry?.rest || telemetry?.bottom || !slots) return;
    const index = selected;
    const previous = curveOfSlot(slots[keySlot[index]]);
    const travel = previous.travel;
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
    const repeats = byId("probe-repeats").valueAsNumber;
    if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) {
        probeText("측정 횟수는 1~5회로 입력하세요.", "error");
        return;
    }
    const flow = {
        link, index, travel, depths, repeats, span: configs[index].span, previous, results: new Map(),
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
            outcome ? ["측정한 깊이가 없어 곡선을 만들지 않았습니다.", "error"] : ["곡선 측정을 취소했습니다.", "pending"];
        probeText(text, tone);
        message(text, tone);
    } else {
        flow.table = curveFromProbes(points, flow.travel);
        renderProbeChart(flow.previous, flow.table, flow.travel, points);
        const advice = noiseAdvice(points, flow.table, flow.span);
        byId("probe-advice").textContent = `노이즈 기준 권장 최소 RT 감도 ≈ ${(advice / 1000).toFixed(2)} mm`;
        byId("probe-review").hidden = false;
        byId("preset-name").value = `측정 곡선 ${userSwitches.length + 1}`;
        probeText(`측정 완료 · ${points.length}개 깊이. 그래프를 확인한 뒤 이름을 정해 프리셋으로 저장하세요.`, "ok");
        message("곡선 측정을 마쳤습니다. 프리셋으로 저장한 뒤 원하는 키에 적용하세요.", "ok");
    }
    renderKeyEditor();
}

byId("probe-start").addEventListener("click", () => void probeMeasure());
byId("probe-retry").addEventListener("click", () => flowNotify(probeFlow, "choice", { type: "retry" }));
byId("probe-skip").addEventListener("click", () => flowNotify(probeFlow, "choice", { type: "skip" }));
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
    probeText("측정 결과를 저장하지 않았습니다.");
    renderKeyEditor();
});
// Enter in the text fields must not submit the switch form around them.
for (const id of ["probe-depths", "probe-repeats", "preset-name"]) byId(id).addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault();
});
byId("preset-name").addEventListener("input", updateControls);
byId("preset-save").addEventListener("click", () => {
    const slot = savableSlot();
    const name = byId("preset-name").value.trim();
    if (!slot || !name || !presetStorage?.available) return;
    const measured = Boolean(probeFlow?.table);
    void run(async () => {
        const current = link;
        try {
            await addPreset(current, name, slot);
            await readPresets(current);
        } catch (error) {
            if (link === current) await readPresets(current).catch(() => {});
            throw error;
        }
        if (link !== current) return;
        if (measured && probeFlow?.table) {
            probeFlow = null;
            byId("probe-results").hidden = byId("probe-review").hidden = true;
            probeText(`'${name}' 프리셋으로 저장했습니다.`, "ok");
        }
        byId("preset-name").value = "";
        fillSwitchOptions(`user:${userSwitches.length - 1}`);
        message(`'${name}' 프리셋을 장치에 저장했습니다. 키를 고르고 선택한 키에 적용을 누르세요.`, "ok");
        renderKeyEditor();
    });
});
byId("profile-name").addEventListener("input", updateControls);
byId("profile-name").addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault();
});
byId("profile-copy").addEventListener("click", () => {
    if (!profiles) return;
    const target = Number(byId("profile-copy-target").value);
    if (target === profiles.active || !confirm(`'${profiles.names[target]}' 프로필을 지금 설정으로 덮어쓸까요?`)) return;
    void run(async () => {
        profiles = { ...profiles, ...parseProfiles(await link.send(`PFCOPY ${target}`)) };
        message(`지금 설정을 '${profiles.names[target]}' 프로필에 저장했습니다.`, "ok");
        renderKeyEditor();
    });
});
byId("profile-rename").addEventListener("click", () => {
    const name = byId("profile-name").value.trim();
    if (!profiles || !name) return;
    const target = profiles.active;
    void run(async () => {
        const current = link;
        await current.send("PFNAME");
        const bytes = nameData(name);
        for (let start = 0; start < bytes.length; start += 12) {
            const reply = await current.send(`PFNAME ${hexOf(bytes.subarray(start, start + 12))}`);
            if (reply !== `PFSTAGED ${Math.min(start + 12, bytes.length)}`) throw new Error("프로필 이름 전송 응답을 확인하지 못했습니다.");
        }
        await current.send(`PFRENAME ${target}`);
        await readProfiles(current);
        if (link !== current) return;
        message(`프로필 이름을 '${profiles.names[target]}'(으)로 바꿨습니다.`, "ok");
        renderKeyEditor();
    });
});
byId("preset-delete").addEventListener("click", () => {
    const choice = byId("switch-preset").value;
    if (!choice.startsWith("user:")) return;
    const index = Number(choice.slice(5));
    const name = userSwitches[index]?.name;
    if (!name || !confirm(`'${name}' 프리셋을 장치에서 삭제할까요? 이미 적용한 키의 곡선은 그대로입니다.`)) return;
    void run(async () => {
        const current = link;
        presetStorage = parsePresetCount(await current.send(`PDEL ${index}`));
        await readPresets(current);
        if (link !== current) return;
        fillSwitchOptions("builtin:0");
        message(`'${name}' 프리셋을 삭제했습니다.`);
        renderKeyEditor();
    });
});
for (const id of ["switch-preset", "switch-travel", "switch-rest", "switch-bottom"]) byId(id).addEventListener("input", () => {
    checkSwitchFields();
    updateControls();
});
byId("switch").addEventListener("submit", (event) => {
    event.preventDefault();
    const curve = switchTarget();
    const list = selectedKeys();
    if (!curve || !slots) return;
    void run(async () => {
        const current = link;
        if (!(await assignSwitch(current, list, curve))) return;
        message(`${list.length === keyNames.length ? "모든 키" : list.map((index) => keyNames[index]).join(", ")}에 스위치를 적용했습니다. ` +
            "센서 보정에서 전체 보정을 다시 하는 것을 권장합니다.", "ok");
    });
});
fillSwitchOptions("builtin:0");
renderKeyEditor();
