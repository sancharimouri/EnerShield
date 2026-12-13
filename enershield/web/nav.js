// "Pages" menu on every app page (bottom right): home, SOC, 3D twin, layout editor, commissioning walk.
const PAGES = [["home/", "Home"], ["index.html", "Safety Operations Center"], ["factory.html", "3D twin"],
               ["editor.html", "Layout editor"], ["walk.html", "Commissioning walk"]];
const here = location.pathname.split("/").pop() || "index.html";
const css = document.createElement("style");
css.textContent = `
.es-pages { position: fixed; right: 14px; bottom: 14px; z-index: 9999; font: 500 13px/1.2 system-ui, sans-serif; }
.es-pages > button { background: #15191cee; color: #ffd27a; border: 1px solid #ffb12b88; border-radius: 8px; padding: 8px 12px; cursor: pointer; }
.es-pages ul { display: none; position: absolute; right: 0; bottom: calc(100% + 6px); margin: 0; padding: 6px; list-style: none;
  background: #15191cf5; border: 1px solid #ffffff26; border-radius: 10px; min-width: 210px; box-shadow: 0 8px 30px #0008; }
.es-pages.open ul { display: block; }
.es-pages a { display: block; padding: 8px 10px; border-radius: 6px; color: #e6eaea; text-decoration: none; }
.es-pages a:hover, .es-pages a:focus-visible { background: #ffb12b22; color: #ffd27a; }
.es-pages a[aria-current] { color: #ffb12b; }`;
const nav = document.createElement("nav");
nav.className = "es-pages"; nav.setAttribute("aria-label", "EnerShield pages");
nav.innerHTML = `<button type="button" aria-expanded="false">Pages ▴</button><ul>${PAGES.map(([href, name]) =>
  `<li><a href="${href}"${href === here ? ' aria-current="page"' : ""}>${name}</a></li>`).join("")}</ul>`;
const btn = nav.querySelector("button");
btn.addEventListener("click", () => btn.setAttribute("aria-expanded", nav.classList.toggle("open")));
addEventListener("click", (e) => { if (!nav.contains(e.target)) { nav.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); } });
addEventListener("keydown", (e) => { if (e.key === "Escape") { nav.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); } });
const slot = document.querySelector("[data-es-pages]");   // a page with a slot shows the menu in its top bar
if (slot) btn.textContent = "Pages ▾";
document.head.append(css); (slot ?? document.body).append(nav);
