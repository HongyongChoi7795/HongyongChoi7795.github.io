let hid;
const list = document.getElementById("devices");
const status = document.getElementById("device-status");
const add = document.getElementById("add-device");
const configurators = Array.from(document.querySelectorAll("#configurators [data-vendor]"), (entry) => ({
    name: entry.textContent.trim(),
    url: entry.href,
    image: entry.dataset.image && new URL(entry.dataset.image, document.baseURI).href,
    filter: {
        vendorId: Number.parseInt(entry.dataset.vendor, 16),
        productId: Number.parseInt(entry.dataset.product, 16),
        usagePage: Number.parseInt(entry.dataset.usagePage, 16),
        usage: Number.parseInt(entry.dataset.usage, 16)
    }
}));
let revision = 0;
let renderedRows = [];

document.getElementById("catalog").replaceChildren(...Array.from(document.querySelectorAll("#configurators [data-vendor]"), (link) => {
    const item = document.createElement("li");
    const card = document.createElement("a");
    const title = document.createElement("strong");
    const description = document.createElement("small");
    const action = document.createElement("span");
    card.href = link.href;
    card.className = "panel";
    if (link.dataset.color) card.style.setProperty("--card", link.dataset.color);
    title.textContent = link.textContent;
    description.textContent = link.dataset.description || "";
    action.textContent = "설정기 열기 →";
    card.append(title, description, action);
    item.append(card);
    return item;
}));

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
            const card = document.createElement(supported.url ? "a" : "div");
            if (supported.url) {
                const url = new URL(supported.url);
                const product = device.productName || "";
                const group = JSON.stringify([url.pathname, product]);
                const index = occurrences.get(group) || 0;
                occurrences.set(group, index + 1);
                url.searchParams.set("device", product);
                url.searchParams.set("slot", index);
                card.href = url.href;
                card.setAttribute("aria-label", supported.name + " 설정기 열기");
            }
            if (supported.image) {
                const image = document.createElement("img");
                image.src = supported.image;
                image.alt = "";
                card.append(image);
            }
            const title = document.createElement("strong");
            title.textContent = supported.name;
            card.append(title);
            if (device.productName && device.productName !== supported.name) {
                const product = document.createElement("small");
                product.textContent = device.productName;
                card.append(product);
            }
            row.append(card);
            rows.push(row);
        }
        const rowsHtml = rows.map((row) => row.outerHTML);
        if (rowsHtml.length !== renderedRows.length || rowsHtml.some((row, index) => row !== renderedRows[index])) {
            list.replaceChildren(...rows);
            renderedRows = rowsHtml;
            list.scrollLeft = 0;
            updateActive();
        }
        const message = rows.length ? `${rows.length}개 장치가 연결되어 있습니다.` : emptyMessage;
        if (status.textContent !== message) status.textContent = message;
    } catch {
        if (request === revision) status.textContent = "장치를 확인하지 못했습니다. 장치 추가를 다시 눌러보세요.";
    }
}

function updateActive() {
    const center = list.getBoundingClientRect().left + list.clientWidth / 2;
    let active = null;
    let best = Infinity;
    for (const row of list.children) {
        const box = row.getBoundingClientRect();
        const distance = Math.abs(box.left + box.width / 2 - center);
        if (distance < best) [active, best] = [row, distance];
    }
    for (const row of list.children) row.classList.toggle("active", row === active);
}

let activeFrame = 0;
list.addEventListener("scroll", () => {
    cancelAnimationFrame(activeFrame);
    activeFrame = requestAnimationFrame(updateActive);
}, { passive: true });
window.addEventListener("resize", updateActive);
list.addEventListener("click", (event) => {
    const row = event.target.closest("li");
    if (!row || row.classList.contains("active")) return;
    event.preventDefault();
    row.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
});
let wheelLock = 0;
// The carousel spans the full window width, so vertical wheel turns are captured only
// over the cards themselves (plus a small margin); elsewhere the page scrolls normally.
const wheelMargin = 48;
function overCards(x) {
    const boxes = Array.from(list.children, (row) => row.getBoundingClientRect());
    if (!boxes.length) return false;
    const left = Math.max(0, Math.min(...boxes.map((box) => box.left)));
    const right = Math.min(window.innerWidth, Math.max(...boxes.map((box) => box.right)));
    return x >= left - wheelMargin && x <= right + wheelMargin;
}
list.addEventListener("wheel", (event) => {
    const vertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
    if (vertical && !overCards(event.clientX)) return;
    const delta = vertical ? event.deltaY : event.deltaX;
    const rows = Array.from(list.children);
    const target = rows[rows.findIndex((row) => row.classList.contains("active")) + Math.sign(delta)];
    if (!target) return;
    event.preventDefault();
    if (event.timeStamp < wheelLock) return;
    wheelLock = event.timeStamp + 450;
    target.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
}, { passive: false });

function refreshWhenVisible() {
    if (document.hidden || (add.disabled && hid)) return;
    if (!hid && navigator.hid?.getDevices && configurators.length) {
        hid = navigator.hid;
        add.disabled = false;
        hid.addEventListener("connect", () => void refresh());
        hid.addEventListener("disconnect", () => void refresh());
    }
    if (hid) void refresh();
    else status.textContent = "WebHID를 사용할 수 없습니다. WebHID를 지원하는 브라우저나 확장 프로그램 상태를 확인하세요.";
}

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

document.addEventListener("visibilitychange", refreshWhenVisible);
window.addEventListener("pageshow", refreshWhenVisible);
setInterval(refreshWhenVisible, 2000);
refreshWhenVisible();
