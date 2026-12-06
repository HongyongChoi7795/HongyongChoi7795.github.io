// WebHID transport for the Pico 2 GPIO keyboard. Ports Device.cs from the Windows companion.
(function () {
    "use strict";
    const P = window.FightingPadProtocol;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    class Board {
        constructor(device) {
            this.device = device;
            this.queue = Promise.resolve();
        }

        get label() { return this.device.productName || "Pico 2 GPIO Keyboard"; }

        async open() {
            if (this.device.opened) return;
            try { await this.device.open(); }
            catch (error) { throw new Error("Pico 2 HID 연결을 열지 못했습니다. 다른 프로그램이 사용 중인지 확인하세요 · " + error.message); }
        }

        async close() {
            try { await this.queue; } catch { /* ignore */ }
            if (this.device.opened) await this.device.close().catch(() => {});
        }

        // Serialise every HID transaction, like the single handle the Windows app used per operation.
        run(task) {
            const operation = this.queue.then(task);
            this.queue = operation.catch(() => {});
            return operation;
        }

        async get(reportId) {
            let view;
            try { view = await this.device.receiveFeatureReport(reportId); }
            catch (error) { throw new Error("Pico 2에서 HID 설정을 읽지 못했습니다 · " + error.message); }
            let bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
            // Chromium prefixes the report ID on some platforms.
            if (bytes.length === P.BODY + 1 && bytes[0] === reportId) bytes = bytes.subarray(1);
            if (bytes.length < P.BODY) throw new Error("Pico 2 HID 응답 길이가 올바르지 않습니다.");
            return Uint8Array.from(bytes.subarray(0, P.BODY));
        }

        async set(reportId, body) {
            try { await this.device.sendFeatureReport(reportId, body); }
            catch (error) { throw new Error("Pico 2로 HID 명령을 보내지 못했습니다 · " + error.message); }
        }

        async readState() { return P.decodeState(await this.get(P.SETTINGS_ID)); }

        async requireBoard(expectedId) {
            const id = (await this.readState()).id;
            if (expectedId && id !== expectedId) throw new Error("선택한 항목에 다른 Pico 2가 연결되어 있습니다. 먼저 보드에서 읽으세요.");
            return id;
        }

        async waitForResponse(boardId, nonce) {
            const started = performance.now();
            do {
                const state = await this.readState();
                if (state.id !== boardId) throw new Error("명령 도중 USB 장치가 바뀌었습니다.");
                if (state.nonce === nonce && state.status !== P.STATUS_PENDING) return state;
                await sleep(25);
            } while (performance.now() - started < 3500);
            throw new Error("Pico 2가 HID 명령의 처리 결과를 보내지 않았습니다.");
        }

        async exchange(boardId, operation, keys, positions) {
            const nonce = P.newNonce();
            if (positions) await this.set(P.POSITION_ID, P.encodePositionRequest(operation, nonce, boardId, keys, positions));
            else await this.set(P.SETTINGS_ID, P.encodeRequest(operation, nonce, boardId, keys));
            return this.waitForResponse(boardId, nonce);
        }

        async readCombos(boardId) {
            const nonce = P.newNonce();
            const blob = new Uint8Array(P.BLOB_BYTES);
            for (let offset = 0; offset < blob.length; offset += P.CHUNK) {
                const request = P.configFrame(P.CONFIG_READ, boardId, nonce, offset);
                await this.set(P.CONFIG_ID, request);
                const response = await this.get(P.CONFIG_ID);
                if (!P.same(request.subarray(0, P.CHUNK_DATA), response.subarray(0, P.CHUNK_DATA)))
                    throw new Error("Pico 2에서 읽은 콤보 설정의 순서가 올바르지 않습니다.");
                blob.set(response.subarray(P.CHUNK_DATA, P.CHUNK_DATA + Math.min(P.CHUNK, blob.length - offset)), offset);
            }
            return P.decodeCombos(blob);
        }

        async readMap(state) {
            const version = P.firmwareVersion(state.firmware);
            const base = { id: state.id, firmware: state.firmware, version, keys: state.keys, positions: null, positionsFixed: false, combos: null };
            if (version < 0x0302) return base;
            const map = P.decodePositionMap(await this.get(P.POSITION_ID), state.id, version >= 0x0304);
            Object.assign(base, map);
            if (version < 0x0305) return base;
            const { combos, keys } = await this.readCombos(map.id);
            return Object.assign(base, { keys, combos });
        }

        read() { return this.run(async () => this.readMap(await this.readState())); }

        save(expectedId, keys, positions) {
            return this.run(async () => {
                const boardId = await this.requireBoard(expectedId);
                const response = await this.exchange(boardId, P.REQUEST_SAVE, keys, positions);
                if (response.status === P.STATUS_FLASH_ERROR) throw new Error("Pico 2에서 키맵을 플래시에 저장하지 못했습니다.");
                const saved = await this.readMap(response);
                if (response.status !== P.STATUS_SAVED || !P.same(saved.keys, keys)
                    || (positions && !P.same(saved.positions, positions)))
                    throw new Error("Pico 2가 요청한 키맵의 저장을 확인하지 않았습니다.");
                return saved;
            });
        }

        saveCombos(expectedId, keys, combos) {
            const blob = P.encodeCombos(combos, keys);
            return this.run(async () => {
                const id = await this.requireBoard(expectedId);
                const nonce = P.newNonce();
                await this.set(P.CONFIG_ID, P.configFrame(P.CONFIG_BEGIN, id, nonce, 0));
                for (let offset = 0; offset < blob.length; offset += P.CHUNK) {
                    const frame = P.configFrame(P.CONFIG_WRITE, id, nonce, offset);
                    frame.set(blob.subarray(offset, offset + Math.min(P.CHUNK, blob.length - offset)), P.CHUNK_DATA);
                    await this.set(P.CONFIG_ID, frame);
                }
                await this.set(P.CONFIG_ID, P.configFrame(P.CONFIG_COMMIT, id, nonce, blob.length));
                const response = await this.waitForResponse(id, nonce);
                if (response.status === P.STATUS_FLASH_ERROR) throw new Error("Pico 2에서 키와 콤보를 플래시에 저장하지 못했습니다.");
                if (response.status !== P.STATUS_SAVED) throw new Error("Pico 2가 키와 콤보 저장을 확인하지 않았습니다.");
                const persisted = await this.readMap(response);
                if (!P.same(persisted.keys, keys) || !P.sameCombos(combos, persisted.combos))
                    throw new Error("보드에서 다시 읽은 콤보 설정이 저장 요청과 다릅니다.");
                return persisted;
            });
        }

        readPins() { return this.run(async () => P.decodePressed(await this.get(P.PIN_ID))); }

        setCapture(expectedId, enabled) {
            return this.run(async () => {
                const id = await this.requireBoard(expectedId);
                const response = await this.exchange(id, enabled ? P.REQUEST_CAPTURE_ON : P.REQUEST_CAPTURE_OFF,
                    new Array(P.PIN_COUNT).fill(0), new Array(P.POSITION_COUNT).fill(0));
                if (response.status !== P.STATUS_SAVED) throw new Error("Pico 2가 버튼 연결 모드에 응답하지 않았습니다.");
            });
        }

        // Older firmware (v3.2–v3.3) only: wait for one physical button. signal.aborted cancels.
        async capturePin(expectedId, occupied, progress, signal) {
            const aborted = () => { if (signal.aborted) throw new DOMException("취소", "AbortError"); };
            try {
                aborted();
                await this.setCapture(expectedId, true);
                const started = performance.now();
                let released = false;
                progress("누르고 있는 버튼을 모두 놓은 뒤 연결할 버튼 하나를 누르세요.");
                while (performance.now() - started < 12000) {
                    aborted();
                    let mask = await this.readPins();
                    if (mask === 0) released = true;
                    else if (released) {
                        if ((mask & (mask - 1)) === 0 && (mask & occupied) === 0) {
                            await sleep(35);
                            aborted();
                            const confirmed = await this.readPins();
                            if (confirmed === mask || confirmed === 0) {
                                let pin = 1;
                                while ((mask >>>= 1) !== 0) ++pin;
                                return pin;
                            }
                        }
                        released = false;
                        progress((mask & occupied) !== 0
                            ? "이미 다른 위치에 연결된 버튼입니다. 모두 놓은 뒤 다른 버튼을 누르세요."
                            : "버튼을 모두 놓은 뒤 하나만 다시 누르세요.");
                    }
                    await sleep(15);
                }
                throw new Error("버튼 연결 시간이 지났습니다. 화면에서 위치를 다시 선택하세요.");
            } finally {
                await this.setCapture(expectedId, false).catch(() => {});
            }
        }

        enterBootsel(expectedId) {
            return this.run(async () => {
                const boardId = await this.requireBoard(expectedId);
                const response = await this.exchange(boardId, P.REQUEST_BOOTSEL, new Array(P.PIN_COUNT).fill(0));
                if (response.status !== P.STATUS_BOOTSEL) throw new Error("Pico 2가 BOOTSEL 재시작을 승인하지 않았습니다.");
                return boardId;
            });
        }
    }

    window.FightingPadBoard = Board;
})();
