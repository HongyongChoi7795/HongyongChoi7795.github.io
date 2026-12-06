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
showView(location.hash.slice(1));
