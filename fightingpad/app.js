// Main configurator UI. Ports MainForm (Program.cs) and ComboEditor.cs from the Windows companion.
(function () {
    "use strict";
    const P = window.FightingPadProtocol;
    const Board = window.FightingPadBoard;
    const $ = (id) => document.getElementById(id);
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const hid = navigator.hid;

    // Button centres measured on the panel drawing (841 × 669 area offset by 126, 91).
    const CENTERS = [
        [265, 157], [381, 157], [496, 157], [612, 157], [728, 157], [844, 157],
        [379, 360], [244, 409], [333, 440], [405, 502], [405, 594],
        [727, 322], [819, 322], [637, 354], [566, 415],
        [773, 403], [865, 403], [685, 434], [612, 495], [612, 694]
    ];

    const ui = {
        state: $("connection-state"), known: $("known-devices"), add: $("add-device"), status: $("status"),
        input: $("input-state"), boardId: $("board-id"), save: $("save"), board: $("board"),
        selection: $("selection"), editor: $("editor"), action: $("action"), key: $("key"),
        bindingControls: $("binding-controls"), bind: $("bind"), unlink: $("unlink"), editCombos: $("edit-combos"),
        note: $("editor-note")
    };

    const app = {
        devices: [], board: null, baseline: null,
        keys: new Array(P.PIN_COUNT).fill(0), positions: new Array(P.POSITION_COUNT).fill(0), combos: null,
        selected: -1, busy: false, capture: null, pressed: 0, monitor: null, dialogOpen: false, preferred: null
    };
    window.FightingPadApp = app;

    const number = (index) => String(index + 1).padStart(2, "0");
    const canEdit = () => !app.busy && app.board && app.baseline && app.baseline.positions;
    const positionsFixed = () => Boolean(app.baseline?.positionsFixed);

    function setStatus(text, error = false) {
        ui.status.textContent = text;
        ui.status.dataset.tone = error ? "error" : "";
    }
    app.setStatus = setStatus;

    function isDirty() {
        const b = app.baseline;
        return Boolean(b && b.positions && (!P.same(b.keys, app.keys) || !P.same(b.positions, app.positions)
            || (app.combos && !P.sameCombos(app.combos, b.combos))));
    }
    app.isDirty = isDirty;
    app.confirmDiscard = () => !isDirty() || confirm("저장하지 않은 변경사항을 버릴까요?");

    function loadMap(map) {
        app.baseline = map;
        app.keys = map.keys.slice();
        app.positions = map.positions ? map.positions.slice() : new Array(P.POSITION_COUNT).fill(0);
        app.combos = map.combos ? P.copyCombos(map.combos) : null;
    }
    app.loadMap = loadMap;

    // ---------- board drawing ----------
    const buttons = CENTERS.map(([x, y], index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pad";
        const size = (index === 19 ? 76 : 66);
        Object.assign(button.style, {
            left: ((x - 126 - size / 2) / 841 * 100) + "%", top: ((y - 91 - size / 2) / 669 * 100) + "%",
            width: (size / 841 * 100) + "%"
        });
        button.innerHTML = "<b></b><small></small>";
        button.addEventListener("click", () => void selectPosition(index));
        ui.board.append(button);
        return button;
    });

    function render() {
        const capturing = Boolean(app.capture);
        const editable = canEdit() && !capturing;
        const pin = app.selected < 0 ? 0 : app.positions[app.selected];
        const enabled = !app.busy && !capturing;
        const fixed = positionsFixed();

        ui.known.disabled = ui.add.disabled = !enabled || !hid;
        ui.bindingControls.hidden = fixed || !app.baseline?.positions;
        ui.bind.disabled = fixed || !(capturing || (editable && pin !== 0));
        ui.bind.textContent = capturing ? "연결 취소" : "다시 연결";
        ui.unlink.disabled = fixed || !editable || pin === 0;
        ui.editor.disabled = !(editable || capturing);
        ui.key.disabled = !editable || pin === 0;
        ui.key.textContent = pin === 0 ? "키보드에서 키 선택" : "키 선택  ·  " + P.keyName(app.keys[pin - 1]);
        ui.action.closest(".field").hidden = ui.editCombos.hidden = !app.combos;
        ui.action.disabled = !editable || pin === 0;
        ui.editCombos.disabled = !editable || !app.combos;
        ui.save.disabled = !editable || !isDirty();
        ui.save.textContent = isDirty() ? "보드에 저장 •" : "보드에 저장";
        ui.selection.textContent = app.selected < 0 ? "버튼 위치 미선택"
            : number(app.selected) + "번  ·  " + (pin === 0 ? "미연결" : fixed ? P.gpioName(pin) + " 고정" : "연결됨 (" + P.gpioName(pin) + ")");
        const mode = !app.combos || app.selected < 0 ? 0 : app.combos.bindings[app.selected];
        ui.action.value = String(mode);

        let linked = 0;
        buttons.forEach((button, i) => {
            const binding = app.positions[i];
            const held = binding !== 0 && (app.pressed & (1 << (binding - 1))) !== 0;
            if (binding) linked |= 1 << (binding - 1);
            const m = app.combos ? app.combos.bindings[i] : 0;
            const name = binding === 0 ? "" : m === P.CANCEL ? "콤보 중지" : m ? "콤보 " + m : P.keyName(app.keys[binding - 1]);
            const shown = name === "미지정" ? "" : name;
            button.querySelector("b").textContent = number(i);
            button.querySelector("small").textContent = shown.length > 6 ? shown.slice(0, 5) + "…" : shown;
            button.setAttribute("aria-label", number(i) + "번 버튼 " + (binding === 0 ? "미연결" : name));
            button.title = button.getAttribute("aria-label");
            button.disabled = !(editable || (capturing && app.selected === i));
            button.dataset.held = String(held);
            button.dataset.linked = String(binding !== 0);
            button.setAttribute("aria-pressed", String(app.selected === i));
        });
        const count = popcount(app.pressed), unlinked = popcount(app.pressed & ~linked);
        ui.input.hidden = count === 0;
        ui.input.textContent = "눌림 " + count + (unlinked ? "  ·  미연결 " + unlinked : "");
        ui.boardId.hidden = !app.baseline;
        ui.boardId.textContent = app.baseline ? P.versionLabel(app.baseline.version) + " · " + app.baseline.id : "";
        ui.state.textContent = app.board ? "연결됨" : app.busy ? "작업 중" : "연결 안 됨";
        ui.state.dataset.tone = app.board ? "ok" : app.busy ? "pending" : "idle";
        ui.note.textContent = !app.baseline ? "" : !app.baseline.positions ? "위치 기반 설정을 사용하려면 펌웨어를 업데이트하세요."
            : !app.combos ? "콤보를 쓰려면 펌웨어를 v3.5로 업데이트하세요." : "";
        app.onRender?.();
    }
    app.render = render;

    function popcount(mask) { let c = 0; while (mask) { mask &= mask - 1; ++c; } return c; }

    // ---------- device discovery ----------
    function matches(device) {
        const f = P.filter;
        return device.vendorId === f.vendorId && device.productId === f.productId
            && device.collections?.some((c) => c.usagePage === f.usagePage && c.usage === f.usage);
    }
    app.matches = matches;

    async function refreshDevices() {
        if (!hid) return;
        app.devices = (await hid.getDevices()).filter(matches);
        const current = app.board?.device;
        const counts = new Map();
        ui.known.replaceChildren(...app.devices.map((device, index) => {
            const name = device.productName || "Pico 2 GPIO Keyboard";
            const n = (counts.get(name) || 0) + 1;
            counts.set(name, n);
            return new Option(n > 1 ? `${name} (${n})` : name, String(index));
        }));
        ui.known.hidden = app.devices.length === 0;
        if (current && app.devices.includes(current)) ui.known.value = String(app.devices.indexOf(current));
        if (app.board || app.busy || app.capture || app.dialogOpen || app.updating) { render(); return; }

        let choice = app.preferred && app.devices.includes(app.preferred) ? app.preferred : null;
        if (!choice) choice = fromQuery();
        if (!choice && app.devices.length === 1) choice = app.devices[0];
        if (choice) await connect(choice, false);
        else {
            ui.known.value = "";
            setStatus(app.devices.length ? "설정할 Pico 2를 선택하세요."
                : "Pico 2를 USB로 연결한 뒤 장치 추가를 눌러 허용하세요. 허용한 장치는 자동으로 찾습니다.");
            render();
        }
    }
    app.refreshDevices = refreshDevices;

    let queryUsed = false;
    function fromQuery() {
        if (queryUsed) return null;
        queryUsed = true;
        const params = new URLSearchParams(location.search);
        if (!params.has("device")) return null;
        const list = app.devices.filter((d) => (d.productName || "") === params.get("device"));
        const slot = Number(params.get("slot"));
        return list[Number.isInteger(slot) && list[slot] ? slot : 0] || null;
    }

    async function closeBoard() {
        stopMonitor();
        const board = app.board;
        app.board = null;
        if (board) await board.close();
    }
    app.closeBoard = closeBoard;

    async function connect(device, allowDiscard) {
        if (app.board?.device === device) return;
        await closeBoard();
        const board = new Board(device);
        await runBusy("Pico 2에서 버튼 설정을 읽는 중…", async () => {
            await board.open();
            const result = await board.read();
            const dirty = isDirty();
            if (dirty && !allowDiscard && app.baseline.id !== result.id) {
                await board.close();
                setStatus("다른 보드의 저장하지 않은 변경사항이 있습니다. 보드를 직접 선택하세요.", true);
                return;
            }
            const preserve = dirty && app.baseline.id === result.id
                && positionsFixed() === result.positionsFixed && Boolean(app.combos) === Boolean(result.combos);
            if (preserve) app.baseline = result; else loadMap(result);
            app.board = board;
            app.preferred = device;
            ui.known.value = String(app.devices.indexOf(device));
            setStatus(result.combos ? "버튼을 골라 키를 클릭하거나 콤보를 연결하세요."
                : result.positionsFixed ? "GPIO 연결이 펌웨어에 고정되어 있습니다. 버튼을 골라 키를 지정하세요."
                : !result.positions ? "위치 기반 설정을 사용하려면 펌웨어를 업데이트하세요."
                : "도면에서 버튼을 선택하세요.");
        }, async () => { await board.close(); });
    }
    app.connect = connect;

    async function runBusy(message, task, onError) {
        app.busy = true;
        stopMonitor();
        setStatus(message);
        render();
        try { await task(); }
        catch (error) {
            setStatus(error.message, true);
            await onError?.(error);
        } finally {
            app.busy = false;
            render();
            startMonitor();
        }
    }
    app.runBusy = runBusy;

    // ---------- live input ----------
    function startMonitor() {
        if (app.busy || app.capture || !app.board || app.monitor || !app.baseline || app.baseline.version < 0x0301) return;
        const token = { stop: false };
        app.monitor = token;
        const board = app.board;
        (async () => {
            let previous = -1;
            while (!token.stop) {
                try {
                    const mask = await board.readPins();
                    if (token.stop) break;
                    if (mask !== previous) { previous = mask; app.pressed = mask; render(); }
                } catch {
                    if (!token.stop) await lost();
                    return;
                }
                await sleep(33);
            }
        })();
    }

    function stopMonitor() {
        app.pressed = 0;
        if (app.monitor) app.monitor.stop = true;
        app.monitor = null;
    }
    app.stopMonitor = stopMonitor;
    app.startMonitor = startMonitor;

    async function lost() {
        if (app.updating) return;
        await closeBoard();
        setStatus("Pico 2 연결이 끊겼습니다. 다시 연결되면 자동으로 찾습니다.");
        render();
    }

    // ---------- editing ----------
    async function selectPosition(index) {
        if (!canEdit() || app.capture) return;
        app.selected = index;
        render();
        if (app.positions[index] === 0 && !positionsFixed()) await capture(index);
        else ui.key.focus();
    }

    function applyBinding(index, pin) {
        const oldPin = app.positions[index];
        if (oldPin !== 0 && oldPin !== pin) {
            app.keys[pin - 1] = app.keys[oldPin - 1];
            app.keys[oldPin - 1] = 0;
        }
        app.positions[index] = pin;
    }

    async function capture(index) {
        if (!canEdit() || positionsFixed()) return;
        const board = app.board, id = app.baseline.id;
        let occupied = 0;
        app.positions.forEach((pin, i) => { if (i !== index && pin) occupied |= 1 << (pin - 1); });
        const controller = new AbortController();
        app.capture = controller;
        stopMonitor();
        setStatus(number(index) + "번 위치에 연결할 버튼을 기다리는 중…");
        render();
        try {
            const pin = await board.capturePin(id, occupied, (text) => { if (app.capture === controller) setStatus(text); }, controller.signal);
            if (!controller.signal.aborted) {
                applyBinding(index, pin);
                setStatus(number(index) + "번 위치를 연결했습니다. 키를 지정한 뒤 보드에 저장하세요.");
            }
        } catch (error) {
            setStatus(error.name === "AbortError" ? "버튼 연결을 취소했습니다." : error.message, error.name !== "AbortError");
        } finally {
            app.capture = null;
            render();
            startMonitor();
        }
    }

    ui.bind.addEventListener("click", () => {
        if (app.capture) app.capture.abort();
        else if (app.selected >= 0) void capture(app.selected);
    });
    ui.unlink.addEventListener("click", () => {
        if (!canEdit() || positionsFixed() || app.selected < 0 || app.positions[app.selected] === 0) return;
        app.keys[app.positions[app.selected] - 1] = 0;
        app.positions[app.selected] = 0;
        setStatus("연결을 해제했습니다. 적용하려면 보드에 저장하세요.");
        render();
    });

    ui.key.addEventListener("click", async () => {
        if (!canEdit() || app.selected < 0 || app.positions[app.selected] === 0) return;
        const index = app.selected, pin = app.positions[index] - 1, board = app.board;
        app.dialogOpen = true;
        try {
            const result = await window.pickKeys([app.keys[pin]], false);
            if (result && board === app.board) {
                app.keys[pin] = result[0] || 0;
                if (app.combos) app.combos.bindings[index] = 0;
                setStatus(number(index) + "번에 " + P.keyName(app.keys[pin]) + "을(를) 배정했습니다.");
            }
        } finally { app.dialogOpen = false; render(); }
    });

    ui.action.addEventListener("change", async () => {
        if (!canEdit() || !app.combos || app.selected < 0 || app.positions[app.selected] === 0) return;
        const index = app.selected, option = Number(ui.action.value);
        if (option >= 1 && option <= P.SLOT_COUNT && app.combos.slots[option - 1].length === 0) {
            if (!(await editCombos(option - 1)) || app.combos.slots[option - 1].length === 0) { render(); return; }
        }
        app.combos.bindings[index] = option;
        setStatus(number(index) + "번 동작을 지정했습니다. 적용하려면 보드에 저장하세요.");
        render();
    });

    ui.editCombos.addEventListener("click", () => {
        const binding = app.selected < 0 || !app.combos ? 0 : app.combos.bindings[app.selected];
        void editCombos(binding >= 1 && binding <= P.SLOT_COUNT ? binding - 1 : 0);
    });

    ui.save.addEventListener("click", async () => {
        if (!canEdit() || app.capture) return;
        const board = app.board, id = app.baseline.id, keys = app.keys.slice();
        const positions = positionsFixed() ? null : app.positions.slice();
        const combos = app.combos ? P.copyCombos(app.combos) : null;
        if (combos) {
            await runBusy("키와 콤보를 Pico 2에 저장하는 중…", async () => {
                loadMap(await board.saveCombos(id, keys, combos));
                setStatus("키와 콤보를 Pico 2에 저장했습니다.");
            });
            return;
        }
        await runBusy(positions ? "버튼 위치와 키를 Pico 2에 저장하는 중…" : "키를 Pico 2에 저장하는 중…", async () => {
            loadMap(await board.save(id, keys, positions));
            setStatus(positions ? "버튼 위치와 키를 Pico 2에 저장했습니다." : "키를 Pico 2에 저장했습니다.");
        });
    });

    // ---------- combo editor ----------
    const cd = {
        dialog: $("combo-dialog"), slot: $("combo-slot"), left: $("combo-left"), right: $("combo-right"),
        facing: $("combo-facing"), steps: $("combo-steps"), empty: $("combo-empty"), add: $("step-add"),
        remove: $("step-remove"), up: $("step-up"), down: $("step-down"), keys: $("step-keys"), ms: $("step-ms"),
        feedback: $("combo-feedback"), apply: $("combo-apply"), cancel: $("combo-cancel")
    };
    let draft = null, stepIndex = -1, comboFinish = null, nestedPicker = false;
    const current = () => draft.slots[Number(cd.slot.value)];

    function fillSteps(index) {
        const steps = current();
        cd.steps.replaceChildren(...steps.map((step, i) => {
            const tr = document.createElement("tr");
            tr.tabIndex = 0;
            tr.setAttribute("aria-selected", "false");
            for (const text of [String(i + 1), step.keys.length ? step.keys.map(P.keyName).join(" + ") : "모두 떼기", step.ms + " ms"]) {
                const td = document.createElement("td");
                td.textContent = text;
                tr.append(td);
            }
            tr.addEventListener("click", () => selectStep(i));
            tr.addEventListener("dblclick", () => { selectStep(i); void editStepKeys(); });
            tr.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void editStepKeys(); } });
            return tr;
        }));
        cd.empty.hidden = steps.length !== 0;
        stepIndex = steps.length ? Math.min(Math.max(index, 0), steps.length - 1) : -1;
        cd.feedback.textContent = "";
        refreshStepControls();
    }

    function selectStep(i) { stepIndex = i; refreshStepControls(); }

    function refreshStepControls() {
        const steps = current();
        [...cd.steps.children].forEach((tr, i) => tr.setAttribute("aria-selected", String(i === stepIndex)));
        cd.add.disabled = steps.length >= P.MAX_STEPS;
        cd.remove.disabled = cd.keys.disabled = cd.ms.disabled = stepIndex < 0;
        cd.up.disabled = stepIndex <= 0;
        cd.down.disabled = stepIndex < 0 || stepIndex >= steps.length - 1;
        if (stepIndex >= 0) cd.ms.value = steps[stepIndex].ms;
    }

    function refreshDirection() {
        cd.left.textContent = "왼쪽  " + P.keyName(draft.left);
        cd.right.textContent = "오른쪽  " + P.keyName(draft.right);
        cd.facing.checked = draft.facingLeft;
    }

    async function nestedPick(initial, multiple, title) {
        nestedPicker = true;
        try { return await window.pickKeys(initial, multiple, title); }
        finally { nestedPicker = false; }
    }

    async function editStepKeys() {
        if (stepIndex < 0) return;
        const index = stepIndex, step = current()[index];
        const result = await nestedPick(step.keys, true);
        if (result) { current()[index] = { ms: step.ms, keys: result }; fillSteps(index); }
    }

    async function changeDirection(isLeft) {
        const result = await nestedPick([isLeft ? draft.left : draft.right], false, isLeft ? "왼쪽 키 선택" : "오른쪽 키 선택");
        if (!result) return;
        if (result.length === 0 || result[0] === (isLeft ? draft.right : draft.left)) {
            cd.feedback.textContent = "왼쪽과 오른쪽에 서로 다른 키를 지정하세요.";
            return;
        }
        if (isLeft) draft.left = result[0]; else draft.right = result[0];
        cd.feedback.textContent = "";
        refreshDirection();
    }

    cd.slot.addEventListener("change", () => fillSteps(0));
    cd.left.addEventListener("click", () => void changeDirection(true));
    cd.right.addEventListener("click", () => void changeDirection(false));
    cd.facing.addEventListener("change", () => { draft.facingLeft = cd.facing.checked; });
    cd.add.addEventListener("click", () => { current().push({ ms: 50, keys: [] }); fillSteps(current().length - 1); });
    cd.remove.addEventListener("click", () => { const i = stepIndex; current().splice(i, 1); fillSteps(i); });
    const move = (delta) => {
        const steps = current(), i = stepIndex;
        const [item] = steps.splice(i, 1);
        steps.splice(i + delta, 0, item);
        fillSteps(i + delta);
    };
    cd.up.addEventListener("click", () => move(-1));
    cd.down.addEventListener("click", () => move(1));
    cd.keys.addEventListener("click", () => void editStepKeys());
    cd.ms.addEventListener("input", () => {
        const value = Number(cd.ms.value);
        if (stepIndex < 0 || !Number.isInteger(value) || value < P.MIN_MS || value > P.MAX_MS) return;
        current()[stepIndex].ms = value;
        cd.steps.children[stepIndex].lastChild.textContent = value + " ms";
    });
    cd.ms.addEventListener("change", () => {
        if (stepIndex < 0) return;
        const value = Math.round(Number(cd.ms.value));
        const clamped = Number.isFinite(value) ? Math.min(P.MAX_MS, Math.max(P.MIN_MS, value)) : current()[stepIndex].ms;
        cd.ms.value = clamped;
        current()[stepIndex].ms = clamped;
        cd.steps.children[stepIndex].lastChild.textContent = clamped + " ms";
    });

    function finishCombo(ok) {
        const resolve = comboFinish;
        comboFinish = null;
        cd.dialog.close();
        resolve?.(ok);
    }
    cd.apply.addEventListener("click", () => {
        try {
            P.encodeCombos(draft, new Array(P.PIN_COUNT).fill(0));
            finishCombo(true);
        } catch (error) { cd.feedback.textContent = error.message; }
    });
    cd.cancel.addEventListener("click", () => finishCombo(false));
    cd.dialog.addEventListener("cancel", (event) => { event.preventDefault(); if (!nestedPicker) finishCombo(false); });

    async function editCombos(slot) {
        if (!canEdit() || !app.combos) return false;
        const board = app.board;
        draft = P.copyCombos(app.combos);
        cd.slot.value = String(slot);
        refreshDirection();
        fillSteps(0);
        app.dialogOpen = true;
        try {
            const ok = await new Promise((resolve) => { comboFinish = resolve; cd.dialog.showModal(); });
            if (!ok || board !== app.board) return false;
            app.combos = draft;
            setStatus("콤보를 편집했습니다. 적용하려면 보드에 저장하세요.");
            return true;
        } finally { app.dialogOpen = false; render(); }
    }

    // ---------- wiring ----------
    ui.known.addEventListener("change", async () => {
        const device = app.devices[Number(ui.known.value)];
        if (!device || device === app.board?.device) return;
        if (!app.confirmDiscard()) { ui.known.value = app.board ? String(app.devices.indexOf(app.board.device)) : ""; return; }
        app.preferred = device;
        await connect(device, true);
    });

    ui.add.addEventListener("click", async () => {
        if (!hid) return;
        try {
            const [device] = await hid.requestDevice({ filters: [P.filter] });
            if (!device) return;
            await refreshDevices();
            if (device !== app.board?.device) {
                if (app.board && !app.confirmDiscard()) return;
                await connect(device, true);
            }
        } catch (error) { setStatus("장치 선택창을 열지 못했습니다 · " + error.message, true); }
    });

    window.addEventListener("beforeunload", (event) => {
        if (isDirty()) { event.preventDefault(); event.returnValue = ""; }
    });

    if (!hid) {
        setStatus("이 브라우저에서 WebHID를 사용할 수 없습니다. WebHID를 지원하는 브라우저나 확장 프로그램을 사용해 주세요.", true);
        render();
    } else {
        hid.addEventListener("connect", () => void refreshDevices());
        hid.addEventListener("disconnect", async ({ device }) => {
            if (app.board?.device === device) await lost();
            await refreshDevices();
        });
        render();
        void refreshDevices();
    }
})();
