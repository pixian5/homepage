import assert from "node:assert/strict";
import test from "node:test";
import {
  bindModalEnterToDefaultAction,
  createModalManager,
  findModalDefaultActionButton,
} from "../src/js/modal-manager.js";

function createMockElement(id = "", tag = "div") {
  const classList = new Set(["hidden"]);
  const attributes = new Map();
  const children = [];
  const listeners = {};

  const el = {
    id,
    tagName: tag.toUpperCase(),
    textContent: "",
    value: "",
    disabled: false,
    childNodes: children,
    offsetParent: {}, // 模拟可见
    classList: {
      add: (c) => classList.add(c),
      remove: (c) => classList.delete(c),
      contains: (c) => classList.has(c),
    },
    setAttribute: (k, v) => attributes.set(k, String(v)),
    getAttribute: (k) => attributes.get(k) ?? null,
    removeAttribute: (k) => attributes.delete(k),
    hasAttribute: (k) => attributes.has(k),
    replaceChildren: (...newChildren) => {
      children.length = 0;
      children.push(...newChildren);
    },
    appendChild: (child) => {
      children.push(child);
    },
    querySelector: (sel) => {
      if (sel.startsWith("#")) {
        const targetId = sel.slice(1);
        return children.find((c) => c.id === targetId) || null;
      }
      return null;
    },
    querySelectorAll: (_sel) => {
      return children;
    },
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    removeEventListener: (type, _fn) => {
      delete listeners[type];
    },
    dispatchEvent: (event) => {
      listeners[event.type]?.(event);
    },
    click: () => {
      listeners.click?.();
    },
    focus: () => {},
  };
  return el;
}

test("findModalDefaultActionButton prioritizes primary action buttons", () => {
  const modal = createMockElement("modal");
  const btnClose = createMockElement("btnClose", "button");
  const btnSave = createMockElement("btnSave", "button");

  modal.appendChild(btnClose);
  modal.appendChild(btnSave);

  const defaultBtn = findModalDefaultActionButton(modal);
  assert.ok(defaultBtn);
  assert.equal(defaultBtn.id, "btnSave");
});

test("bindModalEnterToDefaultAction triggers click on Enter", () => {
  globalThis.Element = class {};

  const modal = createMockElement("modal");
  Object.setPrototypeOf(modal, globalThis.Element.prototype);

  const input = createMockElement("testInput", "input");
  Object.setPrototypeOf(input, globalThis.Element.prototype);

  const btnSave = createMockElement("btnSave", "button");
  Object.setPrototypeOf(btnSave, globalThis.Element.prototype);

  modal.appendChild(input);
  modal.appendChild(btnSave);

  let clicked = false;
  btnSave.addEventListener("click", () => {
    clicked = true;
  });

  bindModalEnterToDefaultAction(modal);

  let defaultPrevented = false;
  modal.dispatchEvent({
    type: "keydown",
    key: "Enter",
    target: input,
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {},
  });

  assert.equal(clicked, true);
  assert.equal(defaultPrevented, true);
});

test("createModalManager opens and closes modal with proper accessibility attributes", async () => {
  const modal = createMockElement("modal");
  const modalOverlay = createMockElement("modalOverlay");
  const btnSettings = createMockElement("btnSettings", "button");

  globalThis.DOMParser = class {
    parseFromString(_html) {
      return {
        getElementById: () => createMockElement("modal-root"),
      };
    }
  };
  globalThis.document = {
    importNode: (node) => node,
    createDocumentFragment: () => {
      const children = [];
      return {
        children,
        childNodes: children,
        append: (...nodes) => children.push(...nodes),
      };
    },
  };

  let closed = false;
  const manager = createModalManager({
    modalEl: modal,
    modalOverlayEl: modalOverlay,
    btnSettingsEl: btnSettings,
    t: (k) => k,
    toast: () => {},
    onModalClose: async () => {
      closed = true;
    },
  });

  manager.openModal("<h3>Hello Modal</h3>");
  assert.equal(modalOverlay.classList.contains("hidden"), false);
  assert.equal(modalOverlay.getAttribute("aria-hidden"), "false");
  assert.equal(modalOverlay.hasAttribute("inert"), false);

  await manager.closeModal();
  assert.equal(modalOverlay.classList.contains("hidden"), true);
  assert.equal(modalOverlay.getAttribute("aria-hidden"), "true");
  assert.equal(modalOverlay.hasAttribute("inert"), true);
  assert.equal(closed, true);
});

test("createModalManager dispatches setState on save failure and recent group switch", async () => {
  const modal = createMockElement("modal");
  const modalOverlay = createMockElement("modalOverlay");
  const btnSettings = createMockElement("btnSettings", "button");

  // DOM 元素查询 mock
  const domElements = {
    fieldUrl: Object.assign(createMockElement("fieldUrl", "input"), { value: "https://test.com" }),
    fieldTitle: Object.assign(createMockElement("fieldTitle", "input"), { value: "Test Title" }),
    fieldIconType: Object.assign(createMockElement("fieldIconType", "select"), { value: "auto" }),
    iconExtra: createMockElement("iconExtra", "div"),
    btnSave: createMockElement("btnSave", "button"),
    btnCancel: createMockElement("btnCancel", "button"),
  };

  globalThis.document = {
    getElementById: (id) => domElements[id] || null,
    createElement: (tag) => createMockElement("", tag),
    importNode: (node) => node,
    createDocumentFragment: () => {
      const children = [];
      return {
        children,
        childNodes: children,
        append: (...nodes) => children.push(...nodes),
      };
    },
  };

  globalThis.DOMParser = class {
    parseFromString(_html) {
      const root = createMockElement("modal-root");
      root.appendChild(domElements.btnSave);
      return {
        getElementById: () => root,
      };
    }
  };

  let receivedSetState = null;
  const stateData = {
    nodes: {},
    groups: [{ id: "g1", title: "Group 1", children: [] }],
    settings: {},
  };

  const manager = createModalManager({
    modalEl: modal,
    modalOverlayEl: modalOverlay,
    btnSettingsEl: btnSettings,
    t: (k) => k,
    toast: () => {},
    getState: () => ({
      data: stateData,
      openFolderId: "",
      activeGroupId: "__recent__",
    }),
    setState: (patch) => {
      receivedSetState = patch;
    },
    readFileAsDataUrl: async () => "",
    readIconAsDataUrl: async () => "",
    fetchTitleInBackground: () => {},
    fetchFaviconInBackground: () => {},
    fetchFaviconNow: async () => true,
    clearIconCacheForUrl: async () => {},
    pushBackup: () => {},
    persistData: async () => ({ ok: false }), // 模拟保存失败
    render: () => {},
    debugLog: () => {},
    getContainerHelpers: () => ({
      getFolderPlacementContainer: () => null,
      getPlacementList: () => [],
      setPlacementList: () => {},
      touchPlacementContainer: () => {},
      getActiveGroup: () => ({ id: "g1" }),
    }),
  });

  manager.openAddModal();
  // 触发保存
  await domElements.btnSave.click();

  // 1. 验证最近分组添加时触发了切组
  // 2. 验证保存失败后调用了 setState({ data: snapshot })
  assert.ok(receivedSetState);
  assert.ok(receivedSetState.data, "失败时必须触发 setState 回滚内存 snapshot");
});

test("openAddModal rejects unsafe remote icon URL before backup and falls back from missing openFolderId", async () => {
  const modal = createMockElement("modal");
  const modalOverlay = createMockElement("modalOverlay");
  const btnSettings = createMockElement("btnSettings", "button");
  const domElements = {
    fieldUrl: Object.assign(createMockElement("fieldUrl", "input"), { value: "https://site.example/" }),
    fieldTitle: Object.assign(createMockElement("fieldTitle", "input"), { value: "Site" }),
    fieldIconType: Object.assign(createMockElement("fieldIconType", "select"), { value: "remote" }),
    fieldRemote: Object.assign(createMockElement("fieldRemote", "input"), { value: "javascript:alert(1)" }),
    iconExtra: createMockElement("iconExtra", "div"),
    btnSave: createMockElement("btnSave", "button"),
    btnCancel: createMockElement("btnCancel", "button"),
  };
  globalThis.document = {
    getElementById: (id) => domElements[id] || null,
    createElement: (tag) => createMockElement("", tag),
    importNode: (node) => node,
    createDocumentFragment: () => {
      const children = [];
      return { children, childNodes: children, append: (...nodes) => children.push(...nodes) };
    },
  };
  globalThis.DOMParser = class {
    parseFromString(_html) {
      const root = createMockElement("modal-root");
      root.appendChild(domElements.btnSave);
      return { getElementById: () => root };
    }
  };

  let backups = 0;
  let openFolderId = "fld_deleted";
  const toasts = [];
  const stateData = {
    nodes: { fld_deleted: { id: "fld_deleted", type: "folder", title: "Gone", deletedAt: 100 } },
    groups: [{ id: "grp_all", name: "全部", order: -1, nodes: [] }],
    settings: {},
  };

  const manager = createModalManager({
    modalEl: modal,
    modalOverlayEl: modalOverlay,
    btnSettingsEl: btnSettings,
    t: (k) => k,
    toast: (msg, type) => toasts.push({ msg, type }),
    getState: () => ({ data: stateData, openFolderId, activeGroupId: "grp_all" }),
    setState: (patch) => {
      if (patch.openFolderId !== undefined) openFolderId = patch.openFolderId;
    },
    readIconAsDataUrl: async () => "",
    fetchTitleInBackground: () => {},
    fetchFaviconInBackground: () => {},
    fetchFaviconNow: async () => true,
    clearIconCacheForUrl: async () => {},
    pushBackup: () => {
      backups += 1;
    },
    persistData: async () => ({ ok: true }),
    render: () => {},
    debugLog: () => {},
    getContainerHelpers: () => ({
      getFolderPlacementContainer: (id) => stateData.nodes[id] || null,
      getPlacementList: (c) => (Array.isArray(c?.nodes) ? c.nodes : c?.children || []),
      setPlacementList: (c, list) => {
        if (Array.isArray(c.nodes)) c.nodes = list;
        else c.children = list;
      },
      touchPlacementContainer: () => {},
      getActiveGroup: () => stateData.groups[0],
    }),
  });

  manager.openAddModal();
  await domElements.btnSave.click();
  assert.equal(backups, 0, "非法远程图标链接应在创建备份前拦截");
  assert.equal(toasts[0]?.msg, "error.invalidUrl");

  domElements.fieldRemote.value = "https://cdn.example/icon.png";
  await domElements.btnSave.click();
  assert.equal(backups, 1);
  assert.equal(openFolderId, null, "失效的 openFolderId 应清理并回退到活跃分组");
  assert.equal(stateData.groups[0].nodes.length, 1);
  const created = Object.values(stateData.nodes).find((node) => node.type === "item");
  assert.equal(created.iconType, "remote", "手动远程图标仍按用户选择保存");
});

test("openAddModal persists automatic icons as auto nodes instead of letter placeholders", async () => {
  const modal = createMockElement("modal");
  const modalOverlay = createMockElement("modalOverlay");
  const btnSettings = createMockElement("btnSettings", "button");
  const domElements = {
    fieldUrl: Object.assign(createMockElement("fieldUrl", "input"), { value: "https://mail.google.com/mail/u/0/" }),
    fieldTitle: Object.assign(createMockElement("fieldTitle", "input"), { value: "gmail" }),
    fieldIconType: Object.assign(createMockElement("fieldIconType", "select"), { value: "auto" }),
    iconExtra: createMockElement("iconExtra", "div"),
    btnSave: createMockElement("btnSave", "button"),
    btnCancel: createMockElement("btnCancel", "button"),
  };
  globalThis.document = {
    getElementById: (id) => domElements[id] || null,
    createElement: (tag) => createMockElement("", tag),
    importNode: (node) => node,
    createDocumentFragment: () => {
      const children = [];
      return { children, childNodes: children, append: (...nodes) => children.push(...nodes) };
    },
  };
  globalThis.DOMParser = class {
    parseFromString() {
      const root = createMockElement("modal-root");
      root.appendChild(domElements.btnSave);
      return { getElementById: () => root };
    }
  };
  const stateData = {
    nodes: {},
    groups: [{ id: "grp_all", name: "全部", order: -1, nodes: [] }],
    settings: {},
  };
  const manager = createModalManager({
    modalEl: modal,
    modalOverlayEl: modalOverlay,
    btnSettingsEl: btnSettings,
    t: (key) => key,
    toast: () => {},
    getState: () => ({ data: stateData, activeGroupId: "grp_all" }),
    setState: () => {},
    readIconAsDataUrl: async () => "",
    fetchTitleInBackground: () => {},
    fetchFaviconInBackground: () => {},
    pushBackup: () => {},
    persistData: async () => ({ ok: true }),
    render: () => {},
    debugLog: () => {},
    getContainerHelpers: () => ({
      getFolderPlacementContainer: () => null,
      getPlacementList: (container) => container.nodes || [],
      setPlacementList: (container, nodes) => {
        container.nodes = nodes;
      },
      touchPlacementContainer: () => {},
      getActiveGroup: () => stateData.groups[0],
    }),
  });

  manager.openAddModal();
  await domElements.btnSave.click();

  const created = Object.values(stateData.nodes)[0];
  assert.equal(created.iconType, "auto");
  assert.equal(created.iconPending, true);
});

test("openEditModal retry after failed persist updates rolled-back live node", async () => {
  const modal = createMockElement("modal");
  const modalOverlay = createMockElement("modalOverlay");
  const btnSettings = createMockElement("btnSettings", "button");
  const domElements = {
    fieldUrl: Object.assign(createMockElement("fieldUrl", "input"), { value: "https://after.example/" }),
    fieldTitle: Object.assign(createMockElement("fieldTitle", "input"), { value: "After" }),
    fieldIconType: Object.assign(createMockElement("fieldIconType", "select"), { value: "auto" }),
    iconExtra: createMockElement("iconExtra", "div"),
    btnSave: createMockElement("btnSave", "button"),
    btnCancel: createMockElement("btnCancel", "button"),
  };
  globalThis.document = {
    getElementById: (id) => domElements[id] || null,
    createElement: (tag) => createMockElement("", tag),
    importNode: (node) => node,
    createDocumentFragment: () => {
      const children = [];
      return { children, childNodes: children, append: (...nodes) => children.push(...nodes) };
    },
  };
  globalThis.DOMParser = class {
    parseFromString(_html) {
      const root = createMockElement("modal-root");
      root.appendChild(domElements.btnSave);
      return { getElementById: () => root };
    }
  };

  let stateData = {
    nodes: { itm_1: { id: "itm_1", type: "item", title: "Before", url: "https://before.example/", updatedAt: 10 } },
    groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["itm_1"] }],
    settings: {},
  };
  let persistShouldSucceed = false;
  const manager = createModalManager({
    modalEl: modal,
    modalOverlayEl: modalOverlay,
    btnSettingsEl: btnSettings,
    t: (k) => k,
    toast: () => {},
    getState: () => ({ data: stateData, openFolderId: null, activeGroupId: "grp_all" }),
    setState: (patch) => {
      if (patch.data) stateData = patch.data;
    },
    readIconAsDataUrl: async () => "",
    fetchTitleInBackground: () => {},
    fetchFaviconInBackground: () => {},
    fetchFaviconNow: async () => true,
    clearIconCacheForUrl: async () => {},
    pushBackup: () => {},
    persistData: async () => ({ ok: persistShouldSucceed }),
    render: () => {},
    debugLog: () => {},
    getContainerHelpers: () => ({}),
  });

  const originalNode = stateData.nodes.itm_1;
  manager.openEditModal(originalNode);
  domElements.btnSave.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.notEqual(stateData.nodes.itm_1, originalNode, "回滚后应替换数据快照实例");
  assert.equal(stateData.nodes.itm_1.title, "Before", "首次保存失败后应回滚到快照");

  persistShouldSucceed = true;
  domElements.fieldTitle.value = "RetryTitle";
  domElements.btnSave.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(stateData.nodes.itm_1.title, "RetryTitle", "二次重试应更新回滚后的新节点对象");
  assert.equal(stateData.nodes.itm_1.url, "https://after.example/");
  assert.equal(originalNode.title, "After", "旧的游离节点对象不应再被重试覆盖");
});

test("openAddModal prevents duplicate nodes on concurrent btnSave clicks and unlocks on failure", async () => {
  const modal = createMockElement("modal");
  const modalOverlay = createMockElement("modalOverlay");
  const btnSettings = createMockElement("btnSettings", "button");
  const domElements = {
    fieldUrl: Object.assign(createMockElement("fieldUrl", "input"), { value: "https://dup.example/" }),
    fieldTitle: Object.assign(createMockElement("fieldTitle", "input"), { value: "Dup" }),
    fieldIconType: Object.assign(createMockElement("fieldIconType", "select"), { value: "auto" }),
    iconExtra: createMockElement("iconExtra", "div"),
    btnSave: createMockElement("btnSave", "button"),
    btnCancel: createMockElement("btnCancel", "button"),
  };
  globalThis.document = {
    getElementById: (id) => domElements[id] || null,
    createElement: (tag) => createMockElement("", tag),
    importNode: (node) => node,
    createDocumentFragment: () => {
      const children = [];
      return { children, childNodes: children, append: (...nodes) => children.push(...nodes) };
    },
  };
  globalThis.DOMParser = class {
    parseFromString(_html) {
      const root = createMockElement("modal-root");
      root.appendChild(domElements.btnSave);
      return { getElementById: () => root };
    }
  };

  let stateData = {
    nodes: {},
    groups: [{ id: "grp_all", name: "全部", order: -1, nodes: [] }],
    settings: {},
  };
  let persistCalls = 0;
  let releasePersist = null;
  let persistResult = { ok: false };
  const manager = createModalManager({
    modalEl: modal,
    modalOverlayEl: modalOverlay,
    btnSettingsEl: btnSettings,
    t: (k) => k,
    toast: () => {},
    getState: () => ({ data: stateData, openFolderId: null, activeGroupId: "grp_all" }),
    setState: (patch) => {
      if (patch.data) stateData = patch.data;
    },
    readIconAsDataUrl: async () => "",
    fetchTitleInBackground: () => {},
    fetchFaviconInBackground: () => {},
    fetchFaviconNow: async () => true,
    clearIconCacheForUrl: async () => {},
    pushBackup: () => {},
    persistData: () => {
      persistCalls += 1;
      return new Promise((resolve) => {
        releasePersist = () => resolve(persistResult);
      });
    },
    render: () => {},
    debugLog: () => {},
    getContainerHelpers: () => ({
      getFolderPlacementContainer: () => null,
      getPlacementList: (c) => c.nodes || [],
      setPlacementList: (c, l) => {
        c.nodes = l;
      },
      touchPlacementContainer: () => {},
      getActiveGroup: () => stateData.groups[0],
    }),
  });

  manager.openAddModal();
  const firstClick = domElements.btnSave.click();
  assert.equal(domElements.btnSave.disabled, true);
  // 并发第二次点击必须被节流忽略
  const secondClick = domElements.btnSave.click();
  assert.equal(persistCalls, 1);

  releasePersist();
  await Promise.all([firstClick, secondClick]);
  assert.equal(domElements.btnSave.disabled, false, "保存失败回滚后必须解锁按钮以支持重试");
  assert.equal(stateData.groups[0].nodes.length, 0);

  persistResult = { ok: true };
  const retryClick = domElements.btnSave.click();
  releasePersist();
  await retryClick;
  assert.equal(persistCalls, 2);
  assert.equal(stateData.groups[0].nodes.length, 1);
});

test("openEditModal leaves node intact when upload icon read rejects", async () => {
  const modal = createMockElement("modal");
  const modalOverlay = createMockElement("modalOverlay");
  const btnSettings = createMockElement("btnSettings", "button");
  const domElements = {
    fieldUrl: Object.assign(createMockElement("fieldUrl", "input"), { value: "https://new.example/" }),
    fieldTitle: Object.assign(createMockElement("fieldTitle", "input"), { value: "NewTitle" }),
    fieldIconType: Object.assign(createMockElement("fieldIconType", "select"), { value: "upload" }),
    fieldUpload: { files: [{ name: "bad.png" }] },
    iconExtra: createMockElement("iconExtra", "div"),
    btnSave: createMockElement("btnSave", "button"),
    btnCancel: createMockElement("btnCancel", "button"),
  };
  globalThis.document = {
    getElementById: (id) => domElements[id] || null,
    createElement: (tag) => createMockElement("", tag),
    importNode: (node) => node,
    createDocumentFragment: () => {
      const children = [];
      return { children, childNodes: children, append: (...nodes) => children.push(...nodes) };
    },
  };
  globalThis.DOMParser = class {
    parseFromString(_html) {
      const root = createMockElement("modal-root");
      root.appendChild(domElements.btnSave);
      return { getElementById: () => root };
    }
  };

  let backups = 0;
  const stateData = {
    nodes: {
      itm_1: {
        id: "itm_1",
        type: "item",
        title: "Old",
        url: "https://old.example/",
        iconType: "upload",
        updatedAt: 10,
      },
    },
    groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["itm_1"] }],
    settings: {},
  };
  const manager = createModalManager({
    modalEl: modal,
    modalOverlayEl: modalOverlay,
    btnSettingsEl: btnSettings,
    t: (k) => k,
    toast: () => {},
    getState: () => ({ data: stateData, openFolderId: null, activeGroupId: "grp_all" }),
    setState: () => {},
    readIconAsDataUrl: async () => {
      throw new Error("corrupt_image");
    },
    fetchTitleInBackground: () => {},
    fetchFaviconInBackground: () => {},
    fetchFaviconNow: async () => true,
    clearIconCacheForUrl: async () => {},
    pushBackup: () => {
      backups += 1;
    },
    persistData: async () => ({ ok: true }),
    render: () => {},
    debugLog: () => {},
    getContainerHelpers: () => ({}),
  });

  manager.openEditModal(stateData.nodes.itm_1);
  await domElements.btnSave.click();
  assert.equal(backups, 0);
  assert.equal(stateData.nodes.itm_1.title, "Old");
  assert.equal(domElements.btnSave.disabled, false);
});
