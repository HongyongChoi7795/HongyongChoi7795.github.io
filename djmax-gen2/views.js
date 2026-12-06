const viewButtons = Array.from(document.querySelectorAll(".dock [data-view]"));
const viewNames = viewButtons.map((button) => button.dataset.view);

function showView(name) {
    if (!viewNames.includes(name)) name = viewNames[0];
    document.body.dataset.view = name;
    for (const button of viewButtons) {
        if (button.dataset.view === name) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
    }
}

for (const button of viewButtons) {
    button.addEventListener("click", () => {
        history.replaceState(null, "", location.search + "#" + button.dataset.view);
        showView(button.dataset.view);
        scrollTo({ top: 0 });
    });
}
window.addEventListener("hashchange", () => showView(location.hash.slice(1)));

// The LED tab exists only while app.js shows the LED form (module present).
const ledForm = document.getElementById("led");
const ledButton = viewButtons.find((button) => button.dataset.view === "led");
function syncLed() {
    ledButton.hidden = ledForm.hidden;
    if (ledForm.hidden && document.body.dataset.view === "led") showView("keys");
}
new MutationObserver(syncLed).observe(ledForm, { attributes: true, attributeFilter: ["hidden"] });
showView(location.hash.slice(1));
syncLed();
