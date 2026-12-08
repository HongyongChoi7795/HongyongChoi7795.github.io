"use strict";
// Pico 2 LED example over Web Serial. The firmware (pico_led_example) takes one command per line and answers with
// "LED format count brightness r g b w r g b w" or "ERR ARG": GET, SET format count brightness, COLOR index r g b w.
const byId = (id) => document.getElementById(id);
const maxLeds = 2;

let port = null;
let writer = null;
let lines = null;      // async iterator over reply lines
let device = null;     // state last confirmed by the Pico
let sending = false;

function message(text, tone = "idle") {
    byId("status").textContent = text;
    byId("status").dataset.tone = tone;
}

function connection(text, tone) {
    byId("connection-state").textContent = text;
    byId("connection-state").dataset.tone = tone;
}

function parseState(line) {
    const [kind, ...fields] = line.split(" ");
    const values = fields.map(Number);
    if (kind !== "LED" || values.length !== 3 + 4 * maxLeds || !values.every(Number.isInteger)) {
        throw new Error(line === "ERR ARG" ? "Pico가 값을 거부했습니다." : "예제 펌웨어의 응답이 아닙니다. 예제 UF2를 넣었는지 확인하세요.");
    }
    const [format, count, brightness] = values;
    const colors = [];
    for (let index = 0; index < maxLeds; ++index) {
        const [r, g, b, w] = values.slice(3 + index * 4, 7 + index * 4);
        colors.push({ r, g, b, w });
    }
    return { format, count, brightness, colors };
}

async function* splitLines(readable) {
    let buffer = "";
    for await (const chunk of readable) {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, end).replace(/\r$/, "");
            buffer = buffer.slice(end + 1);
            if (line) yield line;
        }
    }
}

// One command at a time: write the line, wait up to a second for the reply.
async function request(command) {
    await writer.write(command + "\n");
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("Pico가 응답하지 않습니다.")), 1000));
    const next = lines.next().then(({ value, done }) => {
        if (done) throw new Error("Pico 연결이 끊겼습니다.");
        return value;
    });
    return parseState(await Promise.race([next, timeout]));
}

// The state the page asks for, read from the controls.
function wanted() {
    const colors = ledRows.map(({ color, white }) => {
        const hex = color.value;
        return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16), w: Number(white.value) };
    });
    return { format: Number(byId("format").value), count: Number(byId("count").value), brightness: Number(byId("brightness").value), colors };
}

// Sends whatever differs from the device until the page and the Pico agree; edits during a send are picked up next round.
async function sync() {
    if (sending || !device) return;
    sending = true;
    try {
        for (;;) {
            const target = wanted();
            let command = null;
            if (target.format !== device.format || target.count !== device.count || target.brightness !== device.brightness) {
                command = `SET ${target.format} ${target.count} ${target.brightness}`;
            } else {
                const index = target.colors.findIndex((c, i) => ["r", "g", "b", "w"].some((key) => c[key] !== device.colors[i][key]));
                if (index >= 0) {
                    const c = target.colors[index];
                    command = `COLOR ${index} ${c.r} ${c.g} ${c.b} ${c.w}`;
                }
            }
            if (!command) break;
            device = await request(command);
        }
        message("LED에 반영했습니다.", "ok");
    } catch (error) {
        await disconnect(error.message, "error");
    } finally {
        sending = false;
    }
}

function show(state) {
    byId("format").value = String(state.format);
    byId("count").value = String(state.count);
    byId("brightness").value = String(state.brightness);
    ledRows.forEach(({ color, white }, index) => {
        const c = state.colors[index];
        color.value = "#" + [c.r, c.g, c.b].map((value) => value.toString(16).padStart(2, "0")).join("");
        white.value = String(c.w);
    });
    render();
}

function render() {
    const brightness = Number(byId("brightness").value);
    byId("brightness-value").textContent = `${Math.round(brightness / 2.55)}%`;
    if (document.activeElement !== byId("brightness-exact")) byId("brightness-exact").value = String(brightness);
    const rgbw = byId("format").value === "1";
    const count = Number(byId("count").value);
    ledRows.forEach(({ row, white, whiteValue, swatch, color }, index) => {
        row.hidden = index >= count;
        white.closest(".slider").hidden = !rgbw;
        whiteValue.textContent = white.value;
        swatch.style.background = color.value;
    });
    byId("setup").disabled = byId("colors").disabled = !device;
    byId("connect").textContent = port ? "연결 해제" : "Pico 연결";
}

const ledRows = Array.from({ length: maxLeds }, (_, index) => {
    const row = document.createElement("div");
    row.className = "pico-led-row";
    row.innerHTML = `
      <div class="pico-led-head"><span class="pico-led-swatch" aria-hidden="true"></span><strong>LED ${index + 1}</strong>
        <label class="pico-led-color">색 <input type="color" value="#ff0000"></label></div>
      <div class="slider"><div><label>W (흰색)</label><output>0</output></div><input type="range" min="0" max="255" value="0"></div>`;
    const color = row.querySelector('input[type="color"]');
    const white = row.querySelector('input[type="range"]');
    white.setAttribute("aria-label", `LED ${index + 1} 흰색 채널`);
    byId("led-list").append(row);
    for (const input of [color, white]) input.addEventListener("input", () => { render(); void sync(); });
    return { row, color, white, whiteValue: row.querySelector("output"), swatch: row.querySelector(".pico-led-swatch") };
});

for (const id of ["format", "count", "brightness"]) byId(id).addEventListener("input", () => { render(); void sync(); });
byId("brightness-exact").addEventListener("input", (event) => {
    const value = event.target.valueAsNumber;
    if (!Number.isInteger(value) || value < 0 || value > 255) return;
    byId("brightness").value = String(value);
    render();
    void sync();
});

async function disconnect(text, tone = "idle") {
    const closing = port;
    port = writer = lines = device = null;
    if (closing) {
        try { await closing.close(); } catch { /* the reader or writer may still hold it; unplugging closes it anyway */ }
    }
    connection("연결 안 됨", "idle");
    message(text, tone);
    render();
}

byId("connect").addEventListener("click", async () => {
    if (port) {
        await disconnect("연결을 해제했습니다.");
        return;
    }
    if (!("serial" in navigator)) {
        message("이 브라우저는 Web Serial을 지원하지 않습니다. Chrome 또는 Edge를 쓰세요.", "error");
        return;
    }
    try {
        port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x2e8a }] });
        await port.open({ baudRate: 115200 });
        const encoder = new TextEncoderStream();
        void encoder.readable.pipeTo(port.writable).catch(() => {});
        writer = encoder.writable.getWriter();
        lines = splitLines(port.readable.pipeThrough(new TextDecoderStream()));
        connection("연결 중", "pending");
        device = await request("GET");
        show(device);
        connection("Pico 연결됨", "ok");
        message("Pico를 연결했습니다. 값을 바꾸면 바로 LED에 반영됩니다.", "ok");
    } catch (error) {
        await disconnect(error.name === "NotFoundError" ? "장치를 선택하지 않았습니다." : error.message, error.name === "NotFoundError" ? "idle" : "error");
    }
});
navigator.serial?.addEventListener("disconnect", (event) => {
    if (event.target === port) void disconnect("Pico 연결이 끊겼습니다.", "error");
});

render();
