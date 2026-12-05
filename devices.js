const hid = navigator.hid;
const list = document.getElementById("devices");
const status = document.getElementById("device-status");
const add = document.getElementById("add-device");
const configurators = Array.from(document.querySelectorAll("#configurators a[data-vendor]"), (link) => ({
    link,
    filter: {
        vendorId: Number.parseInt(link.dataset.vendor, 16),
        productId: Number.parseInt(link.dataset.product, 16),
        usagePage: Number.parseInt(link.dataset.usagePage, 16),
        usage: Number.parseInt(link.dataset.usage, 16)
    }
}));
let revision = 0;

function match(device) {
    return configurators.find(({ filter }) => device.vendorId === filter.vendorId &&
        device.productId === filter.productId && device.collections?.some((collection) =>
            collection.usagePage === filter.usagePage && collection.usage === filter.usage));
}

async function refresh(emptyMessage = "표시할 장치가 없습니다. 처음 연결하는 장치는 장치 추가를 눌러 허용하세요.") {
    const request = ++revision;
    try {
        const devices = await hid.getDevices();
        if (request !== revision) return;
        const rows = [];
        const occurrences = new Map();
        for (const device of devices) {
            const supported = match(device);
            if (!supported) continue;
            const row = document.createElement("li");
            const name = document.createElement("div");
            const title = document.createElement("strong");
            title.textContent = supported.link.textContent;
            name.append(title);
            const open = document.createElement("a");
            const url = new URL(supported.link.href);
            const product = device.productName || "";
            const group = JSON.stringify([url.pathname, product]);
            const index = occurrences.get(group) || 0;
            occurrences.set(group, index + 1);
            url.searchParams.set("device", product);
            url.searchParams.set("slot", index);
            open.href = url.href;
            open.textContent = "설정기 열기";
            open.setAttribute("aria-label", supported.link.textContent + " 열기");
            row.append(name, open);
            rows.push(row);
        }
        list.replaceChildren(...rows);
        status.textContent = rows.length ? `${rows.length}개 장치가 연결되어 있습니다.` : emptyMessage;
    } catch {
        if (request === revision) status.textContent = "장치를 확인하지 못했습니다. 장치 추가를 다시 눌러보세요.";
    }
}

if (hid && configurators.length) {
    add.disabled = false;
    add.addEventListener("click", async () => {
        add.disabled = true;
        try {
            const selected = await hid.requestDevice({ filters: configurators.map(({ filter }) => filter) });
            await refresh(selected.length ? undefined : "선택한 장치가 없습니다. 컨트롤러 연결 상태를 확인하세요.");
        } catch {
            status.textContent = "장치 선택창을 열지 못했습니다. 브라우저의 WebHID 권한을 확인하세요.";
        } finally {
            add.disabled = false;
        }
    });
    hid.addEventListener("connect", () => void refresh());
    hid.addEventListener("disconnect", () => void refresh());
    void refresh();
} else {
    status.textContent = "이 브라우저에서 WebHID를 사용할 수 없습니다. Chrome 또는 Edge에서 열어 주세요.";
}
