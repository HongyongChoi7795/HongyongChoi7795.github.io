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
    button.addEventListener("click", () => window.FightingPadViews.show(button.dataset.view));
}
window.addEventListener("hashchange", () => showView(location.hash.slice(1)));
window.FightingPadViews = { show(name) { history.replaceState(null, "", location.search + "#" + name); showView(name); scrollTo({ top: 0 }); } };

// app.js hides a tab (combos) when the board does not support it; leave that view if it is open.
for (const button of viewButtons) {
    new MutationObserver(() => {
        if (button.hidden && document.body.dataset.view === button.dataset.view) showView(viewNames[0]);
    }).observe(button, { attributes: true, attributeFilter: ["hidden"] });
}
const initial = location.hash.slice(1);
showView(viewButtons.find((button) => button.dataset.view === initial && !button.hidden) ? initial : viewNames[0]);
