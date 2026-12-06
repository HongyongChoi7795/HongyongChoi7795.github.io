const element = (id) => document.getElementById(id);
const filter = { vendorId: 0xcafe, productId: 0x4094, usagePage: 0xff60, usage: 0x61 };
const pins = [...Array.from({ length: 23 }, (_, i) => i), 26, 27, 28];
const usages = [0, ...Array.from({ length: 0x70 }, (_, i) => i + 4), 0x87, 0x88, 0x89, 0x8a, 0x8b,
    0x90, 0x91, ...Array.from({ length: 8 }, (_, i) => i + 0xe0)];
const names = {
    0: "미지정", 40: "Enter", 41: "Esc", 42: "Backspace", 43: "Tab", 44: "Space",
    45: "-", 46: "=", 47: "[", 48: "]", 49: "\\", 51: ";", 52: "'", 53: "`", 54: ",", 55: ".", 56: "/",
    57: "Caps Lock", 73: "Insert", 74: "Home", 75: "Page Up", 76: "Delete", 77: "End",
    78: "Page Down", 79: "→", 80: "←", 81: "↓", 82: "↑",
    224: "왼쪽 Ctrl", 225: "왼쪽 Shift", 226: "왼쪽 Alt", 227: "왼쪽 GUI",
    228: "오른쪽 Ctrl", 229: "오른쪽 Shift", 230: "오른쪽 Alt", 231: "오른쪽 GUI"
};
let device, packet, busy = false;
let editors = [];

function keyName(usage) {
    if (usage >= 4 && usage <= 29) return String.fromCharCode(65 + usage - 4);
    if (usage >= 30 && usage <= 39) return String((usage - 29) % 10);
    if (usage >= 58 && usage <= 69) return `F${usage - 57}`;
    if (usage >= 104 && usage <= 115) return `F${usage - 91}`;
    return names[usage] || `HID 0x${usage.toString(16).toUpperCase().padStart(2, "0")}`;
}

function supported(candidate) {
    return candidate.vendorId === filter.vendorId && candidate.productId === filter.productId &&
        candidate.collections?.some((c) => c.usagePage === filter.usagePage && c.usage === filter.usage);
}

function show(text, tone = "idle") {
    element("status").textContent = text;
    element("status").dataset.tone = tone;
}

function controls() {
    element("connect").disabled = busy || !navigator.hid;
    element("connect").textContent = device ? "연결 해제" : "HID 장치 연결";
    element("controls").disabled = busy || !packet;
    element("save").disabled = !packet || !editors.some(({ index, select }) => Number(select.value) !== packet.getUint8(24 + index));
}

async function readReport(current, id) {
    const view = await current.receiveFeatureReport(id);
    if (view.byteLength === 61 && view.getUint8(0) === id) return new DataView(view.buffer, view.byteOffset + 1, 60);
    return view;
}

async function readSettings(current) {
    const view = await readReport(current, 2);
    if (view.byteLength !== 60 || view.getUint32(0) !== 0x50324733 || view.getUint8(4) !== 1) {
        throw new Error("FightingPad 설정 응답을 확인하지 못했습니다.");
    }
    return view;
}

async function closeDevice() {
    const current = device;
    device = packet = null;
    element("version").textContent = "연결 안 됨";
    element("mapping").replaceChildren();
    editors = [];
    controls();
    if (current?.opened) await current.close();
}

async function openDevice(current) {
    if (!supported(current)) throw new Error("FightingPad 설정용 HID 인터페이스를 선택하세요.");
    device = current;
    await current.open();
    const settings = await readSettings(current);
    const layout = await readReport(current, 4);
    if (device !== current) return;
    if (layout.byteLength !== 60 || layout.getUint8(0) !== 1) throw new Error("버튼 위치 정보를 읽지 못했습니다.");
    const positions = Array.from({ length: 20 }, (_, i) => layout.getUint8(40 + i));
    if (positions.some((pin) => pin > pins.length) || positions.some((pin, i) => pin && positions.indexOf(pin) !== i)) {
        throw new Error("버튼 위치 정보가 올바르지 않습니다.");
    }
    packet = settings;
    editors = positions.flatMap((pin, position) => {
        if (!pin) return [];
        const index = pin - 1;
        const label = document.createElement("label");
        label.textContent = `버튼 ${String(position + 1).padStart(2, "0")} · GP${pins[index]}`;
        const select = document.createElement("select");
        select.append(...usages.map((usage) => new Option(keyName(usage), usage)));
        select.value = String(packet.getUint8(24 + index));
        select.addEventListener("change", controls);
        label.append(select);
        element("mapping").append(label);
        return [{ index, select }];
    });
    element("version").textContent = new TextDecoder().decode(new Uint8Array(settings.buffer, settings.byteOffset + 10, 14));
    show("FightingPad가 연결됐습니다.", "ok");
}

element("connect").addEventListener("click", async () => {
    busy = true;
    controls();
    try {
        if (device) {
            await closeDevice();
            show("연결이 해제됐습니다.");
        } else {
            const [selected] = await navigator.hid.requestDevice({ filters: [filter] });
            if (selected) await openDevice(selected);
        }
    } catch (error) {
        try { await closeDevice(); } catch {}
        show(error.message, "error");
    } finally {
        busy = false;
        controls();
    }
});

element("keymap").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!device || !packet || busy) return;
    busy = true;
    controls();
    try {
        const current = device;
        const request = new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength).slice();
        let nonce = 0;
        while (!nonce) nonce = crypto.getRandomValues(new Uint32Array(1))[0];
        const frame = new DataView(request.buffer);
        request[5] = 1;
        frame.setUint32(6, nonce, true);
        for (const { index, select } of editors) request[24 + index] = Number(select.value);
        show("키 배치를 저장하고 있습니다.");
        await current.sendFeatureReport(2, request);
        const deadline = Date.now() + 3500;
        while (Date.now() < deadline) {
            const response = await readSettings(current);
            if (response.getUint32(6, true) === nonce && response.getUint8(5) !== 1) {
                if (response.getUint8(5) !== 2 ||
                    !editors.every(({ index }) => response.getUint8(24 + index) === request[24 + index])) {
                    throw new Error("장치가 키 배치 저장을 확인하지 못했습니다.");
                }
                packet = response;
                show("키 배치를 장치에 저장했습니다.", "ok");
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error("장치의 저장 응답이 지연되고 있습니다. 다시 연결해 저장 상태를 확인하세요.");
    } catch (error) { show(error.message, "error"); }
    finally { busy = false; controls(); }
});

navigator.hid?.addEventListener("disconnect", async (event) => {
    if (event.device !== device) return;
    try { await closeDevice(); } catch {}
    show("FightingPad가 분리됐습니다.");
});

async function connectFromHomepage() {
    controls();
    if (!navigator.hid) {
        show("이 브라우저에서 WebHID를 사용할 수 없습니다.", "error");
        return;
    }
    const name = new URLSearchParams(location.search).get("device");
    if (name === null) return;
    busy = true;
    controls();
    try {
        const matches = (await navigator.hid.getDevices()).filter((candidate) =>
            supported(candidate) && (candidate.productName || "") === name);
        if (matches.length === 1) await openDevice(matches[0]);
        else show("연결할 FightingPad를 선택해 주세요.");
    } catch (error) {
        try { await closeDevice(); } catch {}
        show(error.message, "error");
    } finally { busy = false; controls(); }
}

void connectFromHomepage();
