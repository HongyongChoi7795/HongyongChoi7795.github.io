// On-screen keyboard dialog. Ports KeyPicker.cs (single key or up to four simultaneous combo keys).
(function () {
    "use strict";
    const P = window.FightingPadProtocol;
    const $ = (id) => document.getElementById(id);
    const dialog = $("key-dialog");
    const main = $("key-main");
    const extra = $("key-extra");
    const summary = $("key-summary");
    const clear = $("key-clear");
    const apply = $("key-apply");
    const caps = new Map();
    const WIDTH = 880, HEIGHT = 288, UNIT = 46;
    let chosen = [];
    let multiple = false;
    let finish = null;

    const K = (code, label, width = 1) => ({ code, label: label ?? P.keyName(code), width });
    const Gap = (width) => ({ width });

    function makeCap(code, label) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cap";
        button.textContent = label;
        button.dataset.code = code;
        button.setAttribute("aria-label", P.keyName(code));
        button.addEventListener("click", () => pick(code));
        const list = caps.get(code) || [];
        list.push(button);
        caps.set(code, list);
        return button;
    }

    function row(x, y, keys, comboOnly = false) {
        for (const item of keys) {
            const width = UNIT * item.width;
            if (item.code !== undefined) {
                const cap = makeCap(item.code, item.label);
                Object.assign(cap.style, {
                    left: (x / WIDTH * 100) + "%", top: (y / HEIGHT * 100) + "%",
                    width: ((width - 4) / WIDTH * 100) + "%", height: (38 / HEIGHT * 100) + "%"
                });
                if (comboOnly) cap.dataset.comboOnly = "true";
                main.append(cap);
            }
            x += width;
        }
    }

    row(12, 12, [K(0x29, "Esc"), Gap(0.45), K(0x3a), K(0x3b), K(0x3c), K(0x3d), Gap(0.22),
        K(0x3e), K(0x3f), K(0x40), K(0x41), Gap(0.22), K(0x42), K(0x43), K(0x44), K(0x45)]);
    row(12, 62, [K(0x35), K(0x1e), K(0x1f), K(0x20), K(0x21), K(0x22), K(0x23),
        K(0x24), K(0x25), K(0x26), K(0x27), K(0x2d), K(0x2e), K(0x2a, "Backspace", 2)]);
    row(12, 106, [K(0x2b, "Tab", 1.5), K(0x14), K(0x1a), K(0x08), K(0x15), K(0x17), K(0x1c),
        K(0x18), K(0x0c), K(0x12), K(0x13), K(0x2f), K(0x30), K(0x31, null, 1.5)]);
    row(12, 150, [K(0x39, "Caps", 1.75), K(0x04), K(0x16), K(0x07), K(0x09), K(0x0a), K(0x0b),
        K(0x0d), K(0x0e), K(0x0f), K(0x33), K(0x34), K(0x28, "Enter", 2.25)]);
    row(12, 194, [K(0xe1, "Shift", 2.25), K(0x1d), K(0x1b), K(0x06), K(0x19), K(0x05), K(0x11),
        K(0x10), K(0x36), K(0x37), K(0x38), K(0xe5, "Shift", 2.75)]);
    row(12, 238, [K(0xe0, "Ctrl", 1.25), K(0xe3, "Win", 1.25), K(0xe2, "Alt", 1.25),
        K(0x2c, "Space", 6.25), K(0xe6, "Alt", 1.25), K(0xe7, "Win", 1.25), K(0x65, "메뉴", 1.25), K(0xe4, "Ctrl", 1.25)]);
    row(718, 12, [K(0x46, "PrtSc"), K(0x47, "ScrLk"), K(0x48, "Pause")]);
    row(718, 62, [K(0x49, "Ins"), K(0x4a, "Home"), K(0x4b, "PgUp")]);
    row(718, 106, [K(0x4c, "Del"), K(0x4d, "End"), K(0x4e, "PgDn")]);
    row(764, 194, [K(0x52, "↑")]);
    row(718, 238, [K(0x50, "←"), K(0x51, "↓"), K(0x4f, "→")]);
    row(718, 150, [K(P.FORWARD, "앞", 1.5), K(P.BACK, "뒤", 1.5)], true);

    for (const code of [...P.KEY_NAMES.keys()].sort((a, b) => a - b)) {
        if (code === 0 || caps.has(code)) continue;
        extra.append(makeCap(code, P.KEY_NAMES.get(code)));
    }

    function render() {
        for (const [code, buttons] of caps)
            for (const button of buttons) button.setAttribute("aria-pressed", String(chosen.includes(code)));
        summary.textContent = chosen.length === 0
            ? (multiple ? "키가 없는 단계는 모든 콤보 키를 떼는 단계입니다." : "배정할 키를 클릭하세요.")
            : chosen.map(P.keyName).join(" + ") + (multiple ? `  ·  ${chosen.length} / 4` : "");
    }

    function done(result) {
        const resolve = finish;
        finish = null;
        if (dialog.open) dialog.close();
        resolve?.(result);
    }

    function pick(code) {
        if (!multiple) { done([code]); return; }
        if (chosen.includes(code)) chosen = chosen.filter((item) => item !== code);
        else if (chosen.length < P.MAX_KEYS) chosen.push(code);
        else { summary.textContent = "동시 입력은 최대 4개입니다. 선택한 키를 하나 해제하세요."; return; }
        render();
    }

    function showTab(extraTab) {
        $("tab-main").setAttribute("aria-selected", String(!extraTab));
        $("tab-extra").setAttribute("aria-selected", String(extraTab));
        main.hidden = extraTab;
        extra.hidden = !extraTab;
    }
    $("tab-main").addEventListener("click", () => showTab(false));
    $("tab-extra").addEventListener("click", () => showTab(true));
    clear.addEventListener("click", () => {
        chosen = [];
        if (multiple) render(); else done([]);
    });
    apply.addEventListener("click", () => done(chosen.slice()));
    $("key-cancel").addEventListener("click", () => done(null));
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); done(null); });

    // Resolves to an array of codes (possibly empty) or null when cancelled.
    window.pickKeys = function (initial, allowMultiple, title) {
        multiple = allowMultiple;
        chosen = [...new Set(initial.filter((code) => code !== 0))];
        $("key-title").textContent = title || (multiple ? "콤보 단계에 키 넣기" : "키보드에서 키 선택");
        clear.textContent = multiple ? "선택 지우기" : "미지정";
        apply.hidden = !multiple;
        main.querySelectorAll("[data-combo-only]").forEach((cap) => { cap.hidden = !multiple; });
        showTab(false);
        render();
        return new Promise((resolve) => {
            finish = resolve;
            if (dialog.open) dialog.close();
            dialog.showModal();
        });
    };
})();
