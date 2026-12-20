import assert from "node:assert/strict";
import { test } from "node:test";
import { createSidebarResizer } from "../src/js/sidebar-resizer.js";

function target() {
  const handlers = new Map();
  const attrs = {};
  const classes = new Set();
  return {
    attrs,
    handlers,
    addEventListener: (name, fn) => handlers.set(name, fn),
    removeEventListener: (name, fn) => {
      if (handlers.get(name) === fn) handlers.delete(name);
    },
    setAttribute: (name, value) => {
      attrs[name] = value;
    },
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    async dispatch(name, event = {}) {
      return handlers.get(name)?.({ type: name, preventDefault() {}, stopPropagation() {}, ...event });
    },
  };
}

function setup(saved = 180) {
  const layout = {
    clientWidth: 1000,
    style: {
      setProperty(name, value) {
        layout[name] = value;
      },
    },
  };
  const handle = target();
  const doc = target();
  doc.body = target();
  const win = target();
  win.innerWidth = 1000;
  win.matchMedia = () => ({ matches: false });
  const settings = { sidebarCollapsed: false, sidebarHidden: false };
  const writes = [];
  let errors = 0;
  const area = {
    get(_keys, callback) {
      callback({ homepage_sidebar_width: saved });
    },
    set(value, callback) {
      writes.push(value.homepage_sidebar_width);
      callback();
    },
  };
  const controller = createSidebarResizer({
    layout,
    handle,
    doc,
    win,
    getSettings: () => settings,
    getStorage: () => area,
    t: (key) => key,
    logger: { info() {}, warn() {} },
    onError: () => {
      errors++;
    },
  });
  return { controller, layout, handle, doc, win, settings, writes, area, errors: () => errors };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("恢复保存宽度，拖动即时更新且仅结束时保存", async () => {
  const { controller, layout, handle, doc, writes } = setup(240);
  await controller.start();
  assert.equal(layout["--sidebar-width"], "240px");
  await handle.dispatch("pointerenter");
  assert.equal(handle.classList.contains("is-hovered"), true);
  await handle.dispatch("pointerleave");
  assert.equal(handle.classList.contains("is-hovered"), false);
  await handle.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 200 });
  await doc.dispatch("pointermove", { pointerId: 1, clientX: 300 });
  assert.equal(layout["--sidebar-width"], "340px");
  assert.deepEqual(writes, []);
  await doc.dispatch("pointerup", { pointerId: 1 });
  await settle();
  assert.deepEqual(writes, [340]);
  assert.equal(doc.body.classList.contains("sidebar-resizing"), false);
  controller.stop();
  assert.equal(handle.handlers.size, 0);
});

test("拖动取消回到原宽度，折叠和窄窗口不开始拖动", async () => {
  const { controller, layout, handle, doc, writes, settings, win } = setup();
  await controller.start();
  await handle.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 0 });
  await doc.dispatch("pointermove", { pointerId: 1, clientX: 100 });
  await doc.dispatch("pointercancel", { pointerId: 1 });
  assert.equal(layout["--sidebar-width"], "180px");
  assert.deepEqual(writes, []);
  settings.sidebarCollapsed = true;
  await handle.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 0 });
  assert.equal(doc.body.classList.contains("sidebar-resizing"), false);
  settings.sidebarCollapsed = false;
  win.matchMedia = () => ({ matches: true });
  await handle.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 0 });
  assert.equal(doc.body.classList.contains("sidebar-resizing"), false);
  controller.stop();
});

test("上下限与窗口收缩后恢复偏好，键盘与双击可调整", async () => {
  const { controller, layout, handle, win, writes } = setup(460);
  await controller.start();
  layout.clientWidth = 600;
  await win.dispatch("resize");
  assert.equal(layout["--sidebar-width"], "340px");
  layout.clientWidth = 1000;
  await win.dispatch("resize");
  assert.equal(layout["--sidebar-width"], "460px");
  await handle.dispatch("keydown", { key: "End" });
  assert.equal(handle.attrs["aria-valuenow"], "480");
  await handle.dispatch("dblclick");
  await settle();
  assert.equal(layout["--sidebar-width"], "200px");
  assert.deepEqual(writes, [480, 200]);
  controller.stop();
});

test("异步恢复不覆盖已经发生的拖动，保存失败有反馈", async () => {
  const context = setup();
  let resolveRead;
  context.area.get = (_keys, callback) => {
    resolveRead = callback;
  };
  context.area.set = () => Promise.reject(new Error("synthetic storage failure"));
  const ready = context.controller.start();
  await context.handle.dispatch("keydown", { key: "ArrowRight" });
  resolveRead({ homepage_sidebar_width: 400 });
  await ready;
  await settle();
  assert.equal(context.layout["--sidebar-width"], "210px");
  assert.equal(context.errors(), 1);
  context.controller.stop();
});
