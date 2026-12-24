"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("launcher", Object.freeze({
  list: () => ipcRenderer.invoke("yaver:launcher-list"),
  open: (id) => ipcRenderer.invoke("yaver:launcher-open", String(id)),
  myPcs: () => ipcRenderer.invoke("yaver:launcher-my-pcs"),
}));
