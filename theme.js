// Load synchronously in <head> so the theme is set before first paint.
const themeRoot = document.documentElement;
themeRoot.dataset.theme = localStorage.getItem("theme") || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");

document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.getElementById("theme-toggle");
    if (!toggle) return;
    const show = () => toggle.textContent = themeRoot.dataset.theme === "light" ? "다크 모드" : "라이트 모드";
    toggle.addEventListener("click", () => {
        themeRoot.dataset.theme = themeRoot.dataset.theme === "light" ? "dark" : "light";
        localStorage.setItem("theme", themeRoot.dataset.theme);
        show();
    });
    show();
});
