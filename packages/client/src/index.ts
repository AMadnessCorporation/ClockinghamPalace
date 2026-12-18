export const packageName = "@clockingham/palace-client";

const table = document.createElement("div");
table.dataset.testid = "table";
table.setAttribute("aria-label", "Table");

const surface = document.createElement("div");
surface.className = "surface";

const heading = document.createElement("h1");
heading.textContent = "Clockingham Palace";

const label = document.createElement("p");
label.textContent = "Empty table — no seats yet";

surface.append(heading, label);
table.append(surface);
document.getElementById("app")?.append(table);
