// Public product name. Internal names (DJMAX Con Gen2, file names, USB ids) stay as they are.
const productName = "디맥콘테스트중";
const djmaxHidFilter = { vendorId: 0xcafe, productId: 0x4031, usagePage: 0xffab, usage: 0x0200 };
const reportSize = 64;
const payloadSize = reportSize - 1;
const encoder = new TextEncoder();

function crc32(text) {
    let crc = 0xffffffff;
    for (const byte of encoder.encode(text)) {
        crc ^= byte;
        for (let bit = 0; bit < 8; ++bit) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return ((~crc) >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

function commandReport(id, command) {
    const body = `${id} ${command}`;
    const bytes = encoder.encode(`@${body}*${crc32(body)}\n`);
    if (bytes.length > payloadSize) throw new Error("HID 명령이 너무 깁니다.");
    const report = new Uint8Array(reportSize);
    report[0] = bytes.length;
    report.set(bytes, 1);
    return report;
}

class ReplyReader {
    line = "";

    parse(view) {
        if (view.byteLength !== reportSize || view.getUint8(0) === 0 || view.getUint8(0) > payloadSize) {
            this.line = "";
            return null;
        }
        const count = view.getUint8(0);
        for (let i = 1; i <= count; ++i) {
            const byte = view.getUint8(i);
            if (byte === 10) {
                const frame = /^!(\d+ .+)\*([\dA-F]{8})$/.exec(this.line);
                this.line = "";
                if (!frame || i !== count || crc32(frame[1]) !== frame[2]) return null;
                const space = frame[1].indexOf(" ");
                return { id: Number(frame[1].slice(0, space)), payload: frame[1].slice(space + 1) };
            }
            if (byte === 33) this.line = "!";
            else if (this.line.length >= 447 || byte < 32 || byte > 126) this.line = "";
            else if (this.line) this.line += String.fromCharCode(byte);
        }
        return null;
    }
}

class HidLink {
    constructor(device, onEvent, onLost) {
        this.device = device;
        this.onEvent = onEvent;
        this.onLost = onLost;
        this.reader = new ReplyReader();
        this.queue = Promise.resolve();
        this.sequence = crypto.getRandomValues(new Uint32Array(1))[0] & 0xffffff;
    }

    receive = ({ reportId, data }) => {
        if (reportId !== 0) return;
        const reply = this.reader.parse(data);
        if (!reply) return;
        if (reply.id === 0) this.onEvent(reply.payload);
        if (this.pending?.id === reply.id) this.pending.resolve(reply.payload);
    };

    async open() {
        try { await this.device.open(); }
        catch (error) { throw new Error("HID 장치를 열 수 없습니다 · " + error.message); }
        this.device.addEventListener("inputreport", this.receive);
        let hello;
        try { hello = (await this.send("HELLO")).split(" "); }
        catch (error) { throw new Error("장치는 열렸지만 펌웨어 응답을 받지 못했습니다 · " + error.message); }
        if (hello.length !== 6 || hello[0] !== "HELLO" || hello[2] !== "1") {
            throw new Error("HID 펌웨어 프로토콜을 확인하세요.");
        }
        this.heartbeat = setInterval(async () => {
            if (this.pending) return;
            try { await this.send("PING"); }
            catch (error) { this.onLost(error); }
        }, 1800);
        return hello[1];
    }

    send(command) {
        const operation = this.queue.then(() => this.exchange(command));
        this.queue = operation.catch(() => {});
        return operation;
    }

    async exchange(command) {
        if (this.closed || !this.device.opened) throw new Error("HID 연결을 확인하세요.");
        const id = ++this.sequence;
        const report = commandReport(id, command);
        let timer;
        try {
            const response = new Promise((resolve, reject) => {
                this.pending = { id, resolve, reject };
                timer = setTimeout(() => reject(new Error("장치 응답 시간 초과")), 3500);
            });
            const [, reply] = await Promise.all([this.device.sendReport(0, report), response]);
            if (reply.startsWith("ERR ")) throw new Error(reply);
            return reply;
        } finally {
            clearTimeout(timer);
            this.pending = null;
        }
    }

    async close() {
        this.closed = true;
        clearInterval(this.heartbeat);
        this.device.removeEventListener("inputreport", this.receive);
        this.pending?.reject(new Error("HID 연결 종료"));
        if (this.device.opened) await this.device.close();
    }
}
