"use strict";

const programs = document.getElementById("programs");
const note = document.getElementById("note");
let shown = "";

function say(text, bad = false) {
  note.textContent = text;
  note.className = bad ? "bad" : "";
}

async function open(button, program) {
  if (button.dataset.busy) return; // a double press opens it once
  button.dataset.busy = "1";
  say(`Opening ${program.name}…`);
  const done = await window.launcher.open(program.id);
  say(done.ok ? "" : done.error, !done.ok);
  setTimeout(() => { delete button.dataset.busy; }, 1500);
}

async function draw() {
  const list = await window.launcher.list();
  if (JSON.stringify(list) === shown) return; // keep the focus where it is
  shown = JSON.stringify(list);
  programs.replaceChildren(...list.map((program) => {
    const button = document.createElement("button");
    button.textContent = program.name;
    button.disabled = !program.installed;
    if (!program.installed) {
      const why = document.createElement("small");
      why.textContent = "Not installed";
      button.append(why);
    }
    button.addEventListener("click", () => { void open(button, program); });
    return button;
  }));
}

document.getElementById("pcs").addEventListener("click", () => { void window.launcher.myPcs(); });
window.addEventListener("focus", () => { void draw(); }); // something may have been installed
void draw();
