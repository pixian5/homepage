import { buildCommandPaletteActions, showBatchMoveModal } from "./app-actions.js";
import { bindAppDomEvents } from "./app-events-binder.js";
import { createAppReloadCoordinator, resolveActiveGroupId } from "./app-reload-coordinator.js";
import { getBingWallpaper } from "./bing-wallpaper.js";
import { bookmarksToHomepageData, exportNetscapeBookmarksHtml, parseNetscapeBookmarksHtml } from "./bookmark-html.js";
import { createBookmarkTransfer } from "./bookmark-transfer.js";
import { createBrowserBookmarks } from "./browser-bookmarks.js";
import { pruneUnusedCachesQuietly } from "./cache-cleaner.js";
import { createCommandPalette } from "./command-palette.js";
import { createContextMenuManager } from "./context-menu.js";
import {
  ALL_BOOKMARKS_GROUP_ID,
  canMoveNodeToFolder,
  cloneDataSnapshot,
  createFolderNode,
  createItemNode,
  dedupeData,
  ensureAllBookmarksGroup,
  isAllBookmarksGroup,
  isSafeCssColor,
  markNodeDeleted,
  mergeRootBookmarkData,
  moveNodeInList,
  moveNodeToFolder,
  pruneSyncTombstones,
  repairHomepageData,
  stampNodeFieldChanges,
} from "./data-utils.js";
import { findDuplicateBookmarkGroups, mergeDuplicateBookmarks } from "./dedupe-bookmarks.js";
import { createDragManager } from "./drag-manager.js";
import { createFolderManager } from "./folder-manager.js";
import { createGridRenderer } from "./grid-renderer.js";
import { createHistoryManager } from "./history-manager.js";
import { createI18nManager } from "./i18n-manager.js";
import { createIconManager } from "./icon-manager.js";
import { clearIconCacheForUrl, readIconAsDataUrl, retryFailedIconsIfDue } from "./icons.js";
import { createKeyboardNavigator } from "./keyboard-navigator.js";
import { createModalManager } from "./modal-manager.js";
import { createNodeOpsManager } from "./node-ops-manager.js";
import { createNotificationHub } from "./notification-hub.js";
import { createOpenModeManager } from "./open-mode-manager.js";
import { createPersistenceCoordinator } from "./persistence-coordinator.js";
import { matchesSearchQuery } from "./pinyin-match.js";
import { createRuntimeDiagnostics } from "./runtime-diagnostics.js";
import { createSearchManager } from "./search-manager.js";
import { createSelectionManager } from "./selection-manager.js";
import { createSettingsController } from "./settings-controller.js";
import { createSettingsStateCoordinator } from "./settings-state-coordinator.js";
import {
  detectExtensionPlatform,
  getStorageMode,
  normalizeUrl,
  normalizeUrlWithScheme,
  RECENT_GROUP_ID,
  readFileAsDataUrl,
  registerServiceWorkerIfNeeded,
  storageArea,
} from "./shared-utils.js";
import { createSidebarManager } from "./sidebar-manager.js";
import { createSidebarResizer } from "./sidebar-resizer.js";
import {
  clearData,
  deepClone,
  defaultData,
  defaultSettings,
  detectPreferredLanguage,
  getChromeApi,
  getStorageKey,
  isStorageReadFailure,
  loadData,
  loadDataFromArea,
  loadIconCache,
  normalizeLanguage,
  saveData,
} from "./storage.js";
import { createStorageListener } from "./storage-listener.js";
import { exportSyncBundle, importSyncBundle } from "./sync_bundle.js";
import {
  cancelScheduledPush,
  ensureDevicePairing,
  flushOutbox,
  getOutboxSummary,
  getPendingConflict,
  getSyncStatus,
  initSyncEngine,
  onSyncEnabledChanged,
  pullNow,
  pushNow,
  refreshSyncInterval,
  reloadSyncState,
  resolveDocConflict,
  rotateE2eePassphrase,
  schedulePush,
} from "./sync_engine.js";
import {
  httpGetDevices,
  httpGetSnapshots,
  httpHealth,
  httpPullState,
  httpRestoreSnapshot,
  httpRetireDevice,
} from "./sync_http_transport.js";
import { createDocId, getOrCreateDeviceId } from "./sync_ids.js";
import { mergeHomepage } from "./sync_merge.js";
import {
  normalizeSyncInterval,
  SYNC_INTERVAL_OPTIONS,
  SYNC_OUTBOX_KEY,
  SYNC_STATE_KEY,
  syncBytesBudgetLevel,
} from "./sync_policy.js";
import { estimateSyncProjectionBytes, toSyncDocument } from "./sync_projection.js";
import { startSyncOnLaunch } from "./sync-startup-coordinator.js";
import { createThemeManager } from "./theme-manager.js";
import { createToastManager } from "./toast-manager.js";
import { createTooltipManager } from "./tooltip-manager.js";
import { createTouchDragManager } from "./touch-drag-manager.js";
import { escapeHtml, html, rawHtml, runWithButtonState } from "./ui-utils.js";
import { createViewRenderer } from "./view-renderer.js";
import { attachVisitTracking, recordVisit } from "./visit-history.js";

const $ = (id) => document.getElementById(id);
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const rafThrottle = (fn) => {
  let scheduled = false;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      fn(...lastArgs);
    });
  };
};

const elements = {
  background: $("background"),
  grid: $("grid"),
  emptyState: $("emptyState"),
  emptyHintToggle: $("emptyHintToggle"),
  main: document.querySelector(".main"),
  recentTab: $("recentTab"),
  groupTabs: $("groupTabs"),
  topSearch: $("topSearch"),
  topSearchWrap: $("topSearchWrap"),
  btnAdd: $("btnAdd"),
  btnBatchDelete: $("btnBatchDelete"),
  btnBatchMove: $("btnBatchMove"),
  btnSelectAll: $("btnSelectAll"),
  btnOpenMode: $("btnOpenMode"),
  btnSettings: $("btnSettings"),
  btnSearch: $("btnSearch"),
  btnToggleSidebar: $("btnToggleSidebar"),
  btnAddGroup: $("btnAddGroup"),
  modalOverlay: $("modalOverlay"),
  modal: $("modal"),
  contextMenu: $("contextMenu"),
  toastContainer: $("toastContainer"),
  tooltip: $("tooltip"),
  folderOverlay: $("folderOverlay"),
  folderGrid: $("folderGrid"),
  folderTitle: $("folderTitle"),
  btnCloseFolder: $("btnCloseFolder"),
  btnFolderAdd: $("btnFolderAdd"),
  btnFolderBatchDelete: $("btnFolderBatchDelete"),
  btnFolderBatchMove: $("btnFolderBatchMove"),
  btnFolderDissolve: $("btnFolderDissolve"),
};

let data = null;
/**
 * 当前已应用的背景签名。
 * 同步合并、跨标签页重载这两条路径都会整体替换 data，但不会重跑背景初始化，
 * 导致「从服务器同步过来的背景设置要手动切一下才生效」。用它判断背景相关设置是否变了。
 */
let activeGroupId = null;
let openFolderId = null;
/** 拖拽与重排管理器（drag-manager.js），init 时创建 */
let dragManager = null;
/** 触摸拖拽状态机（touch-drag-manager.js），init 时创建 */
let touchDrag = null;
/** 存储变更热监听（storage-listener.js），init 时创建 */
let storageListener = null;
/** 批量选择管理器（selection-manager.js），init 时创建 */
let selectionMgr = null;
/** 主题与背景管线管理器（theme-manager.js），init 时创建 */
let themeMgr = null;
/** 卡片打开方式管理器（open-mode-manager.js），init 时创建 */
let openModeMgr = null;
/** Toast 提示管理器（toast-manager.js），模块加载即建（全文件大量调用） */
let toastMgr = null;
/** 侧边栏管理器（sidebar-manager.js），init 时创建 */
let sidebarMgr = null;
let sidebarResizer = null;
/** 浏览器原生书签仅作为实时侧栏视图，独立于主页同步数据。 */
let browserBookmarks = null;
let bookmarkTransfer = null;
/** 文件夹覆盖层管理器（folder-manager.js），init 时创建 */
let folderMgr = null;
/** Tooltip 提示管理器（tooltip-manager.js），模块加载即建 */
let tooltipMgr = null;
/** 核心网格渲染器（grid-renderer.js），init 时创建 */
let gridRenderer = null;
/** 数据持久化与时钟协调器（persistence-coordinator.js），init 时创建 */
let persistenceCoordinator = null;
/** 节点与分组操作管理器（node-ops-manager.js），init 时创建 */
let nodeOpsManager = null;
/** 国际化与多语言管理器（i18n-manager.js），init 时创建 */
let i18nManager = null;
/** 键盘无障碍漫游导航器（keyboard-navigator.js），init 时创建 */
let keyboardNav = null;

// Toast 管理器立即创建：模块内任何时点的 toast() 调用都必须可用
toastMgr = createToastManager({
  containerEl: () => elements?.toastContainer || null,
  getDurationMs: () => getToastDurationMs(),
});
// Tooltip 管理器立即创建（渲染卡片即绑定悬停）
tooltipMgr = createTooltipManager({
  tooltipEl: () => elements?.tooltip || null,
  delayMs: 200,
  isEnabled: () => !!data?.settings?.tooltipEnabled,
});
let recentItems = [];
/** 「最近历史」分组管理器（history-manager.js），init 时创建 */
let historyManager = null;
/** 顶部搜索管理器（search-manager.js），init 时创建 */
let searchManager = null;
/** 图标管线管理器（icon-manager.js），init 时创建 */
let iconManager = null;
const settingsStateCoordinator = createSettingsStateCoordinator();
/** 设置面板控制器（settings-controller.js），init 时注入依赖。 */
let settingsCtl = null;
/** 同步异常提示条控制器（init 时创建；storage 监听里可能先于创建触发，故用可选链） */
let syncBanner = null;
let appEventsBinder = null;

// ==================== 常量定义 ====================
const DEFAULT_TOAST_DURATION_SECONDS = 5;

function getToastDurationMs() {
  const seconds = Number(data?.settings?.toastDuration);
  const normalized = Number.isFinite(seconds) ? Math.min(60, Math.max(1, seconds)) : DEFAULT_TOAST_DURATION_SECONDS;
  return normalized * 1000;
}
const STORAGE_RELOAD_DELAY_MS = 120;
const STORAGE_SUPPRESS_MS = 350;
/** 备份指纹忽略的设置键：这些字段变化不构成“值得备份的变更” */
const BACKUP_IGNORED_SETTINGS_KEYS = new Set(["lastActiveGroupId", "lastSaveUrl", "lastSaveTs", "lastSaveToast"]);
const SETTINGS_SAVE_DELAY_MS = 120;

// ---- 运行时诊断与调试：代理到 runtimeDiagnostics ----
const runtimeDiagnostics = createRuntimeDiagnostics({
  getApi: getChromeApi,
});

// ---- 国际化：全部代理到 i18nManager（下游管理器沿用旧函数名） ----
function currentLang() {
  return i18nManager.currentLang();
}

function t(key, vars = null) {
  return i18nManager.t(key, vars);
}

function ensureLanguageSetting() {
  return i18nManager.ensureLanguageSetting();
}

function buildLanguageOptions(selectedLanguage) {
  return i18nManager.buildLanguageOptions(selectedLanguage);
}

function applyStaticI18n() {
  i18nManager.applyStaticI18n();
  browserBookmarks?.updateLabels();
  sidebarResizer?.apply();
}

function debugLog(event, payload = {}) {
  return runtimeDiagnostics.debugLog(event, payload);
}

function getRuntimeInfo() {
  return runtimeDiagnostics.getRuntimeInfo();
}

function getAppVersion() {
  return runtimeDiagnostics.getAppVersion();
}

function shouldDebugPersist() {
  return runtimeDiagnostics.shouldDebugPersist();
}

let appReloadCoordinator = null;
function getAppReloadCoordinator() {
  if (!appReloadCoordinator) {
    appReloadCoordinator = createAppReloadCoordinator({
      getData: () => data,
      setData: (next) => {
        data = next;
      },
      getActiveGroupId: () => activeGroupId,
      setActiveGroupId: (id) => {
        activeGroupId = id;
      },
      getOpenFolderId: () => openFolderId,
      setOpenFolderId: (id) => {
        openFolderId = id;
      },
      loadData: () =>
        loadData({
          onBeforeInternalWrite: () =>
            persistenceCoordinator?.setSuppressStorageUntil?.(Date.now() + STORAGE_SUPPRESS_MS * 4),
        }),
      isStorageReadFailure,
      pullNow,
      resetSettingsClockBaseline,
      resetPlacementClockBaseline,
      getRootContainerById,
      getRootGroup,
      recentGroupId: RECENT_GROUP_ID,
      getSelectionMgr: () => selectionMgr,
      ensureLanguageSetting,
      syncBackupBaseline,
      render,
      processPendingIconFetches: () => iconManager?.processPendingIconFetches(),
      consumeSaveToast,
      schedulePush,
      debugLog,
    });
  }
  return appReloadCoordinator;
}

async function reloadFromStorage() {
  return getAppReloadCoordinator().reloadFromStorage();
}

// 调试接口仅在开发构建中暴露，避免生产环境泄露运行时信息
if (typeof DEBUG !== "undefined" && DEBUG) {
  window.homepageDebugLog = () => {
    return runtimeDiagnostics.getDebugLogs();
  };

  window.homepageDebugEnv = async () => {
    const api = getChromeApi();
    const info = getRuntimeInfo();
    return new Promise((resolve) => {
      if (!api?.storage?.local?.getBytesInUse) return resolve(info);
      api.storage.local.getBytesInUse("homepage_data", (bytes) => {
        resolve({ ...info, bytes });
      });
    });
  };
}

// ---- 通知中枢：外部消息、跨端覆盖提示与保存提示消费 ----
let notificationHub = null;
function getNotificationHub() {
  if (!notificationHub) {
    notificationHub = createNotificationHub({
      getData: () => data,
      toast,
      t,
      persistData,
      storage: typeof localStorage !== "undefined" ? localStorage : null,
      getApi: getChromeApi,
    });
  }
  return notificationHub;
}

function toastSyncMergedOnce() {
  return getNotificationHub().toastSyncMergedOnce();
}

/**
 * 显示 Toast（兼容签名见 toast-manager.js）。
 * 全文件与子组件（modal/drag/selection/...）都沿用这个入口。
 */
function toast(message, actionLabelOrType, actionOrType, type) {
  toastMgr?.toast(message, actionLabelOrType, actionOrType, type);
}

function listenForExternalToast() {
  return getNotificationHub().listenForExternalToast();
}

async function consumeSaveToast() {
  return getNotificationHub().consumeSaveToast();
}

function openUrl(url, mode) {
  return openModeMgr.openUrlWithMode(url, mode);
}

// ---- 持久化协调器透传：上百处调用点沿用这些旧函数名 ----
function pushBackup() {
  return persistenceCoordinator.pushBackup();
}

function syncBackupBaseline(source = data) {
  return persistenceCoordinator.syncBackupBaseline(source);
}

function resetSettingsClockBaseline(source = data) {
  return persistenceCoordinator.resetSettingsClockBaseline(source);
}

function resetPlacementClockBaseline(source = data) {
  return persistenceCoordinator.resetPlacementClockBaseline(source);
}

async function queuePersist() {
  const result = await persistenceCoordinator.queuePersist();
  if (!result.ok) {
    console.warn("[homepage] 排队保存失败", result.err);
    toast(t(result.err?.startsWith("backup_") ? "error.backupStorage" : "error.saveQuota"), "error");
  }
  return result;
}

function persistData() {
  return persistenceCoordinator.persistData();
}

let contextMenuManager = null;
function getContextMenuManager() {
  if (!contextMenuManager) {
    contextMenuManager = createContextMenuManager({
      menuElement: elements.contextMenu,
      t,
      normalizeUrl,
      callbacks: {
        openUrl,
        openFolder,
        dissolveFolder: (folderId) => folderMgr.dismissFolder(folderId),
        openEditModal,
        deleteNodes,
        openAddHistoryToGroup: (node) => historyManager?.openAddToGroupModal(node),
        renameGroup,
        deleteGroup,
      },
    });
  }
  return contextMenuManager;
}

function openContextMenu(x, y, node) {
  getContextMenuManager().showTileMenu(x, y, node, { activeGroupId });
}

function closeContextMenu() {
  getContextMenuManager().closeMenu();
}

function openGroupContextMenu(x, y, group) {
  getContextMenuManager().showGroupMenu(x, y, group);
}

function getCurrentGridElement() {
  return openFolderId ? elements.folderGrid : elements.grid;
}

// ---- 节点与分组操作：全部代理到 nodeOpsManager（下游 drag/grid/context-menu 等沿用旧函数名） ----
function getActiveGroup() {
  return nodeOpsManager.getActiveGroup();
}

function getRootGroup() {
  return nodeOpsManager.getRootGroup();
}

function getRootFolderIds() {
  return nodeOpsManager.getRootFolderIds();
}

function getRootContainers() {
  return nodeOpsManager.getRootContainers();
}

function getRootContainerById(id) {
  return nodeOpsManager.getRootContainerById(id);
}

function getFolderPlacementContainer(folderId) {
  return nodeOpsManager.getFolderPlacementContainer(folderId);
}

function getPlacementList(container) {
  return nodeOpsManager.getPlacementList(container);
}

function setPlacementList(container, list) {
  return nodeOpsManager.setPlacementList(container, list);
}

function getCurrentNodes() {
  const query = elements.topSearch?.value.trim();
  if (query && activeGroupId !== RECENT_GROUP_ID && !openFolderId) {
    return Object.values(data.nodes || {}).filter(
      (node) => !node.deletedAt && !node.purgedAt && matchesSearchQuery(node.title, node.url, query),
    );
  }
  return nodeOpsManager.getCurrentNodes();
}

function removeNodeFromLocation(id) {
  return nodeOpsManager.removeNodeFromLocation(id);
}

function touchPlacementContainer(container) {
  return nodeOpsManager.touchPlacementContainer(container);
}

function moveGroupToIndex(sourceId, index) {
  return nodeOpsManager.moveGroupToIndex(sourceId, index);
}

function renameGroup(group) {
  return nodeOpsManager.renameGroup(group);
}

function deleteGroup(group) {
  return nodeOpsManager.deleteGroup(group);
}

function deleteNodes(ids) {
  return nodeOpsManager.deleteNodes(ids);
}

function moveNodesToContainer(ids, targetContainerId) {
  return nodeOpsManager.moveNodesToContainer(ids, targetContainerId);
}

function openBatchMoveModal(ids, onMoved) {
  showBatchMoveModal({
    ids,
    onMoved,
    data,
    getRootGroup,
    t,
    toast,
    html,
    rawHtml,
    openModal,
    closeModal,
    elements,
    $,
    qsa,
    moveNodesToContainer,
  });
}

let modalManager = null;
function getModalManager() {
  if (!modalManager) {
    modalManager = createModalManager({
      modalEl: elements.modal,
      modalOverlayEl: elements.modalOverlay,
      btnSettingsEl: elements.btnSettings,
      t,
      toast,
      getState: () => ({ data, openFolderId, activeGroupId }),
      setState: (patch) => {
        if (patch.data) data = patch.data;
        if (patch.activeGroupId) activeGroupId = patch.activeGroupId;
        if (patch.openFolderId !== undefined) openFolderId = patch.openFolderId;
      },
      readFileAsDataUrl,
      readIconAsDataUrl,
      fetchTitleInBackground: (nodeId, url) => iconManager.fetchTitleInBackground(nodeId, url),
      fetchFaviconInBackground: (nodeId, url) => iconManager.fetchFaviconInBackground(nodeId, url),
      fetchFaviconNow: (nodeId, url) => iconManager.fetchFaviconNow(nodeId, url),
      clearIconCacheForUrl,
      pushBackup,
      persistData,
      render,
      debugLog,
      getContainerHelpers: () => ({
        getFolderPlacementContainer,
        getPlacementList,
        setPlacementList,
        touchPlacementContainer,
        getActiveGroup,
      }),
      onModalClose: async () => {
        await settingsStateCoordinator.flushPendingSettingsSave({
          getSettingsCtl: () => settingsCtl,
          storageListener,
          appEventsBinder,
        });
      },
    });
  }
  return modalManager;
}

function openModal(html) {
  getModalManager().openModal(html);
}

async function closeModal() {
  await getModalManager().closeModal();
}

function openAddModal() {
  getModalManager().openAddModal();
}

function openEditModal(node) {
  getModalManager().openEditModal(node);
}

/** 离开设置主表单进入子面板前：刷掉 debounce 中的保存，避免改动丢失 */
async function leaveSettingsForSubpanel() {
  await settingsStateCoordinator.leaveSettingsForSubpanel(() => settingsCtl);
}

/**
 * 创建图标管线管理器实例（能力与依赖见 icon-manager.js）：
 * 字母头像、缓存解析、候选回退、失败退避、后台补抓、批量刷新。
 */
function createIconManagerInstance() {
  return createIconManager({
    getData: () => data,
    persistData,
    render,
    stampNodeFieldChanges,
  });
}

/**
 * 创建「最近历史」管理器实例（能力与依赖见 history-manager.js）。
 * fetchRecentHistory / addHistoryToShortcuts / openAddToGroupModal 等均由其提供。
 */
function createHistoryManagerInstance() {
  return createHistoryManager({
    debugLog,
    t,
    toast,
    getData: () => data,
    getRootGroup,
    getRootContainers,
    getRootContainerById,
    isAllBookmarksGroup,
    getPlacementList,
    setPlacementList,
    touchPlacementContainer,
    pushBackup,
    persistData,
    render,
    processPendingIconFetches: () => iconManager.processPendingIconFetches(),
    openModal,
    closeModal,
    html,
    rawHtml,
  });
}

/**
 * 创建顶部搜索管理器实例（实时过滤 / 搜索引擎跳转 / Escape 恢复）。
 */
function createSearchManagerInstance() {
  return createSearchManager({
    searchInput: elements.topSearch,
    searchBtn: elements.btnSearch,
    getData: () => data,
    getActiveGrid: getCurrentGridElement,
    getNodes: () => data.nodes,
    openUrl,
    render,
    onQueryChanged: () => {
      if (elements.topSearch.value.trim() && openFolderId) {
        rememberOpenFolder(null);
        elements.folderOverlay.classList.add("hidden");
        elements.folderOverlay.setAttribute("inert", "");
        elements.folderOverlay.setAttribute("aria-hidden", "true");
      }
      render();
    },
    onFocus: async () => {
      // 历史分组下聚焦搜索框：顺手刷新一次最近访问
      if (activeGroupId === RECENT_GROUP_ID && historyManager) {
        recentItems = await historyManager.fetchRecentHistory();
        render();
      }
    },
    qsa,
  });
}

/**
 * 创建拖拽与重排管理器实例（能力与依赖见 drag-manager.js）：
 * 排序插入 / 放入文件夹 / 拖卡建夹三种意图 + 侧栏分组排序。
 */
function createDragManagerInstance() {
  return createDragManager({
    getData: () => data,
    getState: () => ({ activeGroupId, openFolderId }),
    getActiveGroup,
    getFolderPlacementContainer,
    getPlacementList,
    setPlacementList,
    touchPlacementContainer,
    removeNodeFromLocation,
    moveNodeInList,
    moveNodeToFolder,
    canMoveNodeToFolder,
    createFolderNode: (childIds) =>
      createFolderNode({
        title: t("folder.newTitle"),
        children: childIds,
        existingNodes: data?.nodes,
        minTimestamp: Number(data?.lastUpdated) || 0,
      }),
    moveGroupToIndex,
    pushBackup,
    queuePersist,
    render,
    toast,
    t,
    isRecentGroup: (groupId) => groupId === RECENT_GROUP_ID,
    isAllBookmarksGroup,
    getRootFolderIds,
    isGlobalSearch: () => !!elements.topSearch?.value.trim() && activeGroupId !== RECENT_GROUP_ID,
    qsa,
    qs,
  });
}

/**
 * 创建触摸拖拽状态机实例（能力与依赖见 touch-drag-manager.js），
 * 与 dragManager 通过状态接口协同。
 */
function createTouchDragManagerInstance() {
  return createTouchDragManager({
    dragManager,
    getState: () => ({ activeGroupId, openFolderId }),
    getGrid: (inFolder) => (inFolder ? elements.folderGrid : elements.grid),
    getContainer: () => (openFolderId ? getFolderPlacementContainer(openFolderId) : getActiveGroup()),
    getPlacementList,
    setPlacementList,
    touchPlacementContainer,
    moveNodeInList,
    pushBackup,
    isGlobalSearch: () => !!elements.topSearch?.value.trim() && activeGroupId !== RECENT_GROUP_ID,
    moveGroupToIndex,
    getRootFolderIds,
    getGroupTabs: () => elements.groupTabs,
    queuePersist,
    render,
    openContextMenu,
    closeContextMenu,
    isRecentGroup: (groupId) => groupId === RECENT_GROUP_ID,
    canStartTileTouch: () => !selectionMgr?.isBatchModeActive() && activeGroupId !== RECENT_GROUP_ID,
    resolveExternalDrop: (source, point, x, y) => {
      const nativeTarget = browserBookmarks?.resolveTouchDrop(source, point, x, y);
      if (nativeTarget) return nativeTarget;
      if (source.kind === "home" && point?.closest?.('[data-group-id="grp_all"]')) {
        return {
          element: point.closest('[data-group-id="grp_all"]'),
          perform: () => dragManager.moveNodeToIndex(source.id, getRootGroup(), getRootGroup().nodes.length),
        };
      }
      if (source.kind !== "native") return null;
      const target = point?.closest?.(
        "[data-group-id], #grid .tile, #folderGrid .tile, #grid, #folderGrid, .homepage-bookmarks",
      );
      if (!target) return null;
      const id = target.dataset?.groupId || target.dataset?.id;
      const targetId =
        data.nodes[id]?.type === "folder" || data.groups.some((group) => group.id === id)
          ? id
          : target.id === "folderGrid"
            ? openFolderId
            : target.closest(".homepage-bookmarks")
              ? getRootGroup()?.id
              : getActiveGroup()?.id;
      return targetId
        ? {
            element: target,
            perform: () => moveBookmarkAcross({ direction: "to_homepage", id: source.id, targetId }),
          }
        : null;
    },
    onExternalError: (error) => {
      console.warn("[bookmarks] 触摸移动失败", error?.message);
      toast(t("browserBookmarks.moveFailed"), "error");
    },
  });
}

/**
 * 创建存储变更热监听实例（扩展 onChanged + Web storage 事件双通道）。
 * 自身写入抑制窗口 / 时间戳回声判定 / 设置弹窗挂起补刷全部内聚于监听器。
 */
function createStorageListenerInstance() {
  return createStorageListener({
    dataKey: getStorageKey(),
    syncKeys: [SYNC_STATE_KEY, SYNC_OUTBOX_KEY],
    getData: () => data,
    isPersistInFlight: () => persistenceCoordinator?.isPersistInFlight() || false,
    isSuppressed: () => persistenceCoordinator?.isStorageSuppressed() || false,
    isSettingsOpen: () => settingsStateCoordinator.isSettingsOpen(),
    reload: () => reloadFromStorage(),
    onSyncKeysChanged: () => void syncBanner?.refresh?.(),
    reloadDelayMs: STORAGE_RELOAD_DELAY_MS,
    syncKeysDelayMs: 200,
  });
}

/**
 * 创建核心网格渲染器实例（布局计算 + 卡片 DOM + 事件装配 + 空状态）。
 */
function createGridRendererInstance() {
  return createGridRenderer({
    getElements: () => elements,
    getData: () => data,
    getState: () => ({ activeGroupId, openFolderId }),
    getCurrentNodes,
    getSearchQuery: () => elements.topSearch?.value || "",
    getAdditionalSearchResultCount: () => browserBookmarks?.getSearchResultCount() || 0,
    suppressEmptyState: () => browserBookmarks?.isActive() && !elements.topSearch?.value.trim(),
    getRecentItems: () => recentItems,
    loadIconCache,
    iconManager,
    dragManager,
    touchDrag,
    openModeMgr,
    selectionMgr,
    tooltipMgr,
    historyManager,
    openFolder,
    openUrl,
    openContextMenu,
    toast,
    t,
    isRecentGroup: (groupId) => groupId === RECENT_GROUP_ID,
    qs,
  });
}

/**
 * 创建持久化与时钟协调器实例（串行保存链 / 自动备份 / 时钟基线 / 抑制窗）。
 */
/**
 * 创建国际化管理器实例（语言规范化 / 翻译 / 静态文案注入）。
 */
function createI18nManagerInstance() {
  return createI18nManager({
    getData: () => data,
    getElements: () => elements,
    getActiveGroupId: () => activeGroupId,
    isRecentGroup: (groupId) => groupId === RECENT_GROUP_ID,
  });
}

function createPersistenceCoordinatorInstance() {
  return createPersistenceCoordinator({
    getData: () => data,
    getDeviceId: () => getOrCreateDeviceId(),
    saveData: (next, useSync) => saveData(next, useSync, { onRebased: render }),
    loadDataFromArea,
    schedulePush,
    debugLog,
    shouldDebugPersist,
    storageSuppressMs: STORAGE_SUPPRESS_MS,
    backupIgnoredSettingsKeys: BACKUP_IGNORED_SETTINGS_KEYS,
  });
}

/**
 * 创建节点与分组操作管理器实例（删除/撤销/分组操作/容器导航）。
 */
function createNodeOpsManagerInstance() {
  return createNodeOpsManager({
    getData: () => data,
    getState: () => ({ activeGroupId, openFolderId }),
    setActiveGroupId: (id) => {
      activeGroupId = id;
    },
    getRecentItems: () => recentItems,
    pushBackup,
    queuePersist,
    render,
    toast,
    t,
    getFolderManager: () => folderMgr,
    closeFolder: () => folderMgr?.closeFolder?.(),
    undoTimeoutMs: 10000,
    isRecentGroup: (groupId) => groupId === RECENT_GROUP_ID,
  });
}

function openFolder(folderId) {
  clearBookmarkSearch();
  browserBookmarks?.deactivate();
  folderMgr.openFolder(folderId);
}

/** 导航到具体目录时结束全局搜索，避免目录内容继续受旧查询过滤。 */
function clearBookmarkSearch() {
  if (!elements.topSearch.value) return;
  elements.topSearch.value = "";
  selectionMgr?.clearSelection();
  document.body.classList.remove("bookmark-search-active");
  $("homepageSearchTitle")?.classList.add("hidden");
}

function rememberOpenFolder(id) {
  openFolderId = id;
  try {
    localStorage.setItem("homepage_open_folder", id || "");
  } catch {}
}

function closeFolder() {
  folderMgr.closeFolder();
}

/**
 * 创建文件夹覆盖层管理器实例（展开/后退/关闭、重命名、解散回填）。
 */
function createFolderManagerInstance() {
  return createFolderManager({
    getElements: () => elements,
    getData: () => data,
    getOpenFolderId: () => openFolderId,
    setOpenFolderId: rememberOpenFolder,
    getActiveGroup,
    getPlacementList,
    setPlacementList,
    touchPlacementContainer,
    markNodeDeleted,
    stampNodeFieldChanges,
    pushBackup,
    queuePersist,
    render,
    toast,
    t,
    getActiveElement: () => document.activeElement,
  });
}

/**
 * 创建侧边栏管理器实例（渲染分组 Tab、折叠状态机、标签同步）。
 */
function createSidebarManagerInstance() {
  return createSidebarManager({
    getElements: () => elements,
    getData: () => data,
    getState: () => ({ activeGroupId, openFolderId }),
    setActiveGroup: (groupId) => {
      activeGroupId = groupId;
    },
    closeFolder: () => {
      rememberOpenFolder(null);
      elements.folderOverlay.classList.add("hidden");
      elements.folderOverlay.setAttribute("inert", "");
      elements.folderOverlay.setAttribute("aria-hidden", "true");
    },
    onNavigate: clearBookmarkSearch,
    persist: () => queuePersist(),
    render,
    t,
    isRecentGroup: (groupId) => groupId === RECENT_GROUP_ID,
    isAllBookmarksGroup,
    isClickSuppressed: () => !!touchDrag?.isClickSuppressed(),
    bindSidebarFolderEvents: (btn, opts) => dragManager.bindSidebarFolderEvents(btn, opts),
    bindGroupTouchEvents: (btn, opts) => touchDrag.bindGroupTouchEvents(btn, opts),
    openGroupContextMenu,
    qsa,
    getDocumentBody: () => document.body,
  });
}

/**
 * 创建打开方式管理器实例（修饰键/中键判定、双环境打开、模式循环切换）。
 */
function createOpenModeManagerInstance() {
  return createOpenModeManager({
    getData: () => data,
    persist: () => persistData(),
    recordVisit,
    toast,
    t,
    getButton: () => elements.btnOpenMode,
  });
}

/**
 * 创建批量选择管理器实例（能力与依赖见 selection-manager.js）。
 */
function createSelectionManagerInstance() {
  return createSelectionManager({
    getState: () => ({ activeGroupId, openFolderId }),
    getNodes: getCurrentNodes,
    getGrid: (inFolder) => (inFolder ? elements.folderGrid : elements.grid),
    getMain: () => elements.main,
    deleteNodes,
    requestMoveNodes: (ids, onMoved) => openBatchMoveModal(ids, onMoved),
    toast,
    t,
    isRecentGroup: (groupId) => groupId === RECENT_GROUP_ID,
    qsa,
    rafThrottle,
  });
}

/**
 * 创建主题与背景管线实例（能力与依赖见 theme-manager.js）。
 */
function createThemeManagerInstance() {
  return createThemeManager({
    getData: () => data,
    getBackgroundEl: () => elements.background,
    getBingWallpaper,
    isSafeCssColor,
    toast,
    t,
  });
}

async function init() {
  debugLog("init_start", getRuntimeInfo());
  // 国际化管理器最先创建：后续所有 manager 的文案与渲染都依赖 t()
  i18nManager = createI18nManagerInstance();
  // 持久化协调器：后续任何 persist / 重载 / 监听都会用到它的状态
  persistenceCoordinator = createPersistenceCoordinatorInstance();
  nodeOpsManager = createNodeOpsManagerInstance();
  // 图标管线与拖拽管理器先建好（renderGrid / 弹窗 / 存储监听都会用到）
  iconManager = createIconManagerInstance();
  themeMgr = createThemeManagerInstance();
  openModeMgr = createOpenModeManagerInstance();
  sidebarMgr = createSidebarManagerInstance();
  folderMgr = createFolderManagerInstance();
  selectionMgr = createSelectionManagerInstance();
  dragManager = createDragManagerInstance();
  touchDrag = createTouchDragManagerInstance();
  // 网格渲染器依赖以上全部 manager 实例，必须最后创建
  gridRenderer = createGridRendererInstance();
  storageListener = createStorageListenerInstance();
  storageListener.bind();
  // 纯 Web / PWA 模式（无扩展 API 直接打开页面）：数据走 localStorage，扩展专属能力已安全降级
  if (getStorageMode() === "web-local") {
    console.info("[homepage] Web 模式就绪：无扩展环境，数据保存在浏览器 localStorage，历史/标签页等扩展能力已降级");
    // 注册离线 Service Worker（https / localhost 安全上下文时生效）
    void registerServiceWorkerIfNeeded();
  }
  // 设置面板控制器：注入数据访问、共享状态与 UI/业务依赖。
  // 使用 getter 读取 data，保证控制器始终看到最新的主页数据。
  settingsCtl = createSettingsController({
    getData: () => data,
    setData: (next) => {
      data = next;
    },
    getActiveGroupId: () => activeGroupId,
    setActiveGroupId: (id) => {
      activeGroupId = id;
    },
    state: settingsStateCoordinator.state,
    syncBackupBaseline,
    ui: {
      $,
      qsa,
      html,
      rawHtml,
      escapeHtml,
      t,
      currentLang,
      toast,
      elements,
      openModal,
      closeModal,
      runWithButtonState,
      render,
      persistData,
      queuePersist,
      pushBackup,
      processPendingIconFetches: () => iconManager.processPendingIconFetches(),
      loadBackground: (opts) => themeMgr.loadBackground(opts),
      applyDensity: () => themeMgr.applyDensity(),
      applyTheme: () => themeMgr.applyTheme(),
      applyStaticI18n,
      applySidebarState: () => sidebarMgr?.applySidebarState(),
      buildLanguageOptions,
      leaveSettingsForSubpanel,
      readFileAsDataUrl,
      getAppVersion,
      detectExtensionPlatform,
      detectPreferredLanguage,
    },
    deps: {
      normalizeUrl,
      normalizeUrlWithScheme,
      normalizeLanguage,
      normalizeSyncInterval,
      suppressStorage: () => persistenceCoordinator?.setSuppressStorageUntil?.(Date.now() + STORAGE_SUPPRESS_MS * 4),
      clearData,
      defaultData,
      defaultSettings,
      deepClone,
      cloneDataSnapshot,
      repairHomepageData,
      markNodeDeleted,
      mergeRootBookmarkData,
      mergeHomepage,
      toSyncDocument,
      createItemNode,
      stampNodeFieldChanges,
      resetSettingsClockBaseline,
      resetPlacementClockBaseline,
      getRootGroup,
      getRootContainers,
      getRootContainerById,
      getPlacementList,
      setPlacementList,
      touchPlacementContainer,
      removeNodeFromLocation,
      findDuplicateBookmarkGroups,
      mergeDuplicateBookmarks,
      isAllBookmarksGroup,
      refreshAllIcons: (nodes) => iconManager.batchRefreshAllIcons(nodes),
      syncBytesBudgetLevel,
      estimateSyncProjectionBytes,
      createDocId,
      getOrCreateDeviceId,
      getSyncStatus,
      getOutboxSummary,
      buildSyncDiagnosticReport: (options) => runtimeDiagnostics.buildSyncDiagnosticReport(options),
      getPendingConflict,
      reloadSyncState,
      resolveDocConflict,
      pullNow,
      pushNow,
      rotateE2eePassphrase,
      onSyncEnabledChanged,
      refreshSyncInterval,
      cancelScheduledPush,
      exportSyncBundle,
      importSyncBundle,
      httpHealth,
      httpPullState,
      httpGetDevices,
      httpRetireDevice,
      httpGetSnapshots,
      httpRestoreSnapshot,
      ensureDevicePairing,
      exportNetscapeBookmarksHtml,
      exportMoveRecovery: getChromeApi()?.bookmarks ? () => exportBookmarkTransferRecovery() : null,
      parseNetscapeBookmarksHtml,
      bookmarksToHomepageData,
      ALL_BOOKMARKS_GROUP_ID,
      RECENT_GROUP_ID,
      SYNC_INTERVAL_OPTIONS,
      DEFAULT_TOAST_DURATION_SECONDS,
      SETTINGS_SAVE_DELAY_MS,
    },
  });

  initSyncEngine({
    getData: () => data,
    setData: (next) => {
      data = next;
    },
    saveLocal: async (next, options) => {
      pruneSyncTombstones(next);
      persistenceCoordinator?.setSuppressStorageUntil?.(Date.now() + STORAGE_SUPPRESS_MS * 4);
      try {
        return await saveData(next, false, options);
      } finally {
        persistenceCoordinator?.setSuppressStorageUntil?.(Date.now() + STORAGE_SUPPRESS_MS * 4);
      }
    },
    createSafetySnapshot: async () => {
      try {
        pushBackup();
      } catch (e) {
        console.warn("sync safety pushBackup failed", e);
      }
    },
    onMerged: async (_next, stats) => {
      // merge 成功几乎总会 applied；仅当远端 revision 推进，或用户选了「用云端」才提示
      if (stats?.applied) {
        resetSettingsClockBaseline(data);
        resetPlacementClockBaseline(data);
        syncBackupBaseline(data);
        if (stats.remoteNewer || stats.choice === "remote") {
          // 频率限制：多设备互相推送时不至于每次刷新都弹
          toastSyncMergedOnce();
        }
        // render() 内部会重新应用主题/密度/背景，覆盖远端改的「副作用型」设置
        render();
        iconManager.processPendingIconFetches();
      }
    },
  });
  // Safari 无系统 history：在新标签页也挂 tabs 监听作为兜底
  try {
    attachVisitTracking();
  } catch (e) {
    console.warn("attachVisitTracking failed", e);
  }
  listenForExternalToast();
  // 历史管理器先建好，再并行 loadData 与拉取最近历史，减少首屏等待
  historyManager = createHistoryManagerInstance();
  const recentPromise = historyManager.fetchRecentHistory();
  const localData = await loadData();
  debugLog("init_local", {
    groups: localData.groups?.length || 0,
    nodes: Object.keys(localData.nodes || {}).length,
    lastUpdated: localData.lastUpdated || 0,
    syncEnabled: !!localData.settings?.syncEnabled,
  });
  data = localData;
  const deduped = dedupeData(data);
  const languageInitialized = ensureLanguageSetting();
  if ((deduped || languageInitialized) && !isStorageReadFailure(localData)) {
    persistenceCoordinator?.setSuppressStorageUntil?.(Date.now() + STORAGE_SUPPRESS_MS * 4);
    try {
      await saveData(data, false);
    } finally {
      persistenceCoordinator?.setSuppressStorageUntil?.(Date.now() + STORAGE_SUPPRESS_MS * 4);
    }
  }
  syncBackupBaseline(data);
  resetSettingsClockBaseline(data);
  resetPlacementClockBaseline(data);
  debugLog("init_ready", {
    groups: data.groups?.length || 0,
    nodes: Object.keys(data.nodes || {}).length,
    lastUpdated: data.lastUpdated || 0,
    deduped,
    activeGroupId,
  });
  const preferredGroupId = data.settings.lastActiveGroupId;
  activeGroupId = resolveActiveGroupId(preferredGroupId, {
    getRootContainerById,
    getRootGroup,
    recentGroupId: RECENT_GROUP_ID,
  });
  if (preferredGroupId !== activeGroupId && preferredGroupId !== RECENT_GROUP_ID) {
    data.settings.lastActiveGroupId = activeGroupId;
  }
  recentItems = await recentPromise;
  keyboardNav = createKeyboardNavigator({
    getData: () => data,
    getState: () => ({ activeGroupId, openFolderId }),
    getElements: () => elements,
    closeFolder,
    deleteNodes,
    qsa,
  });
  const commandPalette = createCommandPalette({
    getData: () => data,
    t,
    openBookmark: (node) => {
      if (node?.url) openUrl(node.url, data?.settings?.openMode || "current");
    },
    navigateToFolder: ({ id, rootGroupId }) => {
      const target = data?.nodes?.[id];
      if (target?.type !== "folder" || target.deletedAt || target.purgedAt) return;
      if (rootGroupId) {
        const rootGroup = Array.isArray(data?.groups) ? data.groups.find((g) => g.id === rootGroupId) : null;
        if (!rootGroup || (!rootGroup.deletedAt && !rootGroup.purgedAt)) {
          activeGroupId = rootGroupId;
        }
      }
      openFolder(id);
    },
    getActions: () =>
      buildCommandPaletteActions({
        t,
        openAddModal,
        openSettingsModal: () => settingsCtl?.openSettingsModal(),
        getData: () => data,
        pullNow,
        clickDedupeButton: () => $("btnDedupeBookmarks")?.click(),
        toggleTheme: () => {
          const cur = data?.settings?.theme || "system";
          const next = cur === "dark" ? "light" : "dark";
          if (data?.settings) {
            data.settings.theme = next;
            themeMgr.applyTheme();
            queuePersist();
          }
        },
        toggleSidebar: () => {
          if (data?.settings) {
            data.settings.sidebarHidden = !data.settings.sidebarHidden;
            sidebarMgr?.applySidebarState();
            queuePersist();
          }
        },
      }),
  });
  commandPalette.bindGlobalShortcut();
  themeMgr.applyDensity();
  themeMgr.applyTheme();
  sidebarMgr?.applySidebarState();
  closeModal();
  let rememberedFolder;
  try {
    rememberedFolder = localStorage.getItem("homepage_open_folder");
  } catch {}
  closeFolder();
  // 先渲染 UI，图标走缓存瞬显；背景和图标重试后台异步进行，不阻塞首屏
  render();
  sidebarResizer = createSidebarResizer({
    layout: document.querySelector(".layout"),
    handle: $("sidebarResizeHandle"),
    getSettings: () => data.settings,
    t,
    onError: () => toast(t("sidebar.resizeSaveFailed"), "error"),
  });
  void sidebarResizer.start();
  browserBookmarks = createBrowserBookmarks({
    api: getChromeApi(),
    elements: {
      section: $("browserBookmarks"),
      toggle: $("btnBrowserBookmarks"),
      panel: $("browserBookmarksPanel"),
      tree: $("browserBookmarksTree"),
      status: $("browserBookmarksStatus"),
      retry: $("btnRetryBrowserBookmarks"),
      view: $("browserBookmarksView"),
      grid: $("browserBookmarksGrid"),
      back: $("btnBrowserBookmarksBack"),
      title: $("browserBookmarksTitle"),
      homepageGrid: elements.grid,
    },
    t,
    openBookmark: (url, event) => openModeMgr.openCard(url, event),
    iconManager,
    getSettings: () => data.settings,
    getSearchQuery: () => (activeGroupId === RECENT_GROUP_ID ? "" : elements.topSearch?.value || ""),
    onEmptyStateChanged: () => gridRenderer?.updateEmptyState(),
    getHomepageDrag: () => dragManager.getDragState()?.id || dragManager.getDraggingGroupId(),
    touchDrag,
    onNavigate: clearBookmarkSearch,
    moveAcross: (request) => moveBookmarkAcross(request),
    onMoveError: () => toast(t("browserBookmarks.moveFailed"), "error"),
    selectNative: () => {
      activeGroupId = getRootGroup().id;
      closeFolder();
      selectionMgr.clearSelection();
      for (const button of qsa("#groupTabs .active, #recentTab.active")) button.classList.remove("active");
    },
    expandSidebar: () => {
      if (data.settings.sidebarCollapsed) {
        data.settings.sidebarCollapsed = false;
        sidebarMgr.applySidebarState();
        queuePersist();
        return true;
      }
    },
  });
  if (getChromeApi()?.storage?.local)
    bookmarkTransfer = createBookmarkTransfer({
      api: getChromeApi(),
      beforeMove: async () => {
        const result = await persistData();
        if (!result?.ok) throw new Error("save_failed");
      },
      onChanged: async () => {
        await reloadFromStorage();
        await browserBookmarks.refresh();
        $("bookmarkTransferStatus").classList.add("hidden");
        render();
      },
    });
  void browserBookmarks.start();
  if (data.nodes[rememberedFolder]?.type === "folder" && !data.nodes[rememberedFolder].deletedAt)
    folderMgr.openFolder(rememberedFolder);
  if (bookmarkTransfer)
    void bookmarkTransfer.recover().catch((error) => {
      console.warn("[bookmarks] 待完成移动需要重试", error?.message);
      toast(t("browserBookmarks.moveFailed"), "error");
      $("bookmarkTransferStatus").classList.remove("hidden");
    });
  $("btnRetryBookmarkTransfer").addEventListener("click", () => {
    void bookmarkTransfer
      ?.recover()
      .then(showBookmarkTransferResult)
      .catch((error) => {
        console.warn("[bookmarks] 重试移动失败", error?.message);
        toast(t("browserBookmarks.moveFailed"), "error");
      });
  });
  $("btnExportBookmarkTransfer").addEventListener("click", () => {
    void exportBookmarkTransferRecovery();
  });
  $("btnCancelBookmarkTransfer").addEventListener("click", () => {
    void bookmarkTransfer
      ?.cancel()
      .then(({ skipped, markerCount }) => {
        $("bookmarkTransferStatus").classList.add("hidden");
        if (skipped) toast(t("browserBookmarks.noPendingMove"), "warning");
        else if (markerCount === null) toast(t("browserBookmarks.markersUnknown"), "warning");
        else if (markerCount > 0) toast(t("browserBookmarks.markersLeft", { count: markerCount }), "warning");
        else toast(t("browserBookmarks.copiesKept"));
      })
      .catch((error) => {
        console.warn("[bookmarks] 保留副本操作失败", error?.message);
        toast(t("browserBookmarks.moveFailed"), "error");
      });
  });
  document.addEventListener(
    "click",
    (event) => {
      if (event.target.closest?.("#groupTabs, #recentTab, #btnAddGroup")) browserBookmarks.deactivate();
    },
    true,
  );
  const nativeDropTarget = (event) => {
    const target = event.target.closest?.(
      "[data-group-id], #grid .tile, #folderGrid .tile, #grid, #folderGrid, .homepage-bookmarks",
    );
    if (!target) return null;
    const id = target.dataset?.groupId || target.dataset?.id;
    if (id && data.groups.some((group) => group.id === id)) return id;
    if (id && data.nodes[id]?.type === "folder") return id;
    if (target.id === "folderGrid") return openFolderId;
    return target.closest(".homepage-bookmarks") ? getRootGroup()?.id : openFolderId || getActiveGroup()?.id;
  };
  document.addEventListener(
    "dragover",
    (event) => {
      if (!browserBookmarks.nativeSource(event) || !nativeDropTarget(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    },
    true,
  );
  document.addEventListener(
    "drop",
    (event) => {
      const id = browserBookmarks.nativeSource(event);
      const targetId = nativeDropTarget(event);
      if (!id || !targetId) return;
      event.preventDefault();
      event.stopPropagation();
      void moveBookmarkAcross({ direction: "to_homepage", id, targetId });
    },
    true,
  );
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) {
      browserBookmarks.stop();
      sidebarResizer.stop();
    }
  });
  iconManager.processPendingIconFetches();
  themeMgr.loadBackground({ silent: true });
  void retryFailedIconsIfDue(data.settings)
    .then((recoveredCount) => {
      if (recoveredCount > 0) {
        console.info(`[homepage] 定时图标重试恢复 ${recoveredCount} 项，刷新首页图标`);
        render();
      }
    })
    .catch((error) => console.warn("[homepage] 定时图标重试失败", error));
  void consumeSaveToast();
  // 缓存瘦身：首屏渲染后异步执行，不阻塞加载。
  // 清理已删书签残留的图标缓存，以及背景非 bing 时无用的壁纸缓存（实测单张 442KB）。
  void pruneUnusedCachesQuietly({ getData: () => data });
  const syncLaunch = startSyncOnLaunch({
    settings: data.settings,
    refreshSyncInterval,
    reloadSyncState,
    getOutboxSummary,
    pullNow,
    pushNow,
    flushOutbox,
    openSettingsModal: () => settingsCtl?.openSettingsModal(),
    getStorage: () => storageArea(false),
    t: (k, vars) => t(k, vars),
    render,
  });
  if (syncLaunch?.syncBanner) {
    syncBanner = syncLaunch.syncBanner;
  }
}

let viewRenderer = null;
function getViewRenderer() {
  if (!viewRenderer) {
    viewRenderer = createViewRenderer({
      getData: () => data,
      getElements: () => elements,
      ensureAllBookmarksGroup,
      applyStaticI18n,
      getSidebarMgr: () => sidebarMgr,
      getGridRenderer: () => gridRenderer,
      getOpenModeMgr: () => openModeMgr,
      getSelectionMgr: () => selectionMgr,
      getThemeMgr: () => themeMgr,
    });
  }
  return viewRenderer;
}

function render() {
  const query = elements.topSearch?.value.trim() || "";
  const searching = !!query && activeGroupId !== RECENT_GROUP_ID;
  document.body.classList.toggle("bookmark-search-active", searching);
  const homeLabel = $("homepageSearchTitle");
  if (homeLabel) {
    homeLabel.classList.toggle("hidden", !searching);
    if (searching) homeLabel.textContent = `${t("search.homepage")} · ${getCurrentNodes().length}`;
  }
  getViewRenderer().render();
  browserBookmarks?.renderActive();
}

function showBookmarkTransferResult(result) {
  if (result?.ok && !result.skipped) toast(t("browserBookmarks.moved"));
  else if (result?.skipped) toast(t("browserBookmarks.noPendingMove"), "warning");
}

async function exportBookmarkTransferRecovery() {
  try {
    if (!bookmarkTransfer) throw new Error("unavailable");
    const recovery = await bookmarkTransfer.exportRecovery();
    const blob = new Blob([recovery], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `homepage-move-recovery-${Date.now()}.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t("browserBookmarks.recoveryExported"));
  } catch (error) {
    console.warn("[bookmarks] 导出移动恢复文件失败", error?.message);
    toast(t("browserBookmarks.moveFailed"), "error");
  }
}

async function moveBookmarkAcross(request) {
  try {
    if (!bookmarkTransfer) throw new Error("unavailable");
    const result = await bookmarkTransfer.move(request);
    dragManager.cleanupDragState();
    toast(t("browserBookmarks.moved"));
    return result;
  } catch (error) {
    console.warn("[bookmarks] 跨分组移动未完成", error?.message);
    $("bookmarkTransferStatus").classList.remove("hidden");
    toast(t("browserBookmarks.moveFailed"), t("browserBookmarks.retryMove"), () => {
      void bookmarkTransfer
        ?.recover()
        .then(showBookmarkTransferResult)
        .catch(() => toast(t("browserBookmarks.moveFailed"), "error"));
    });
    await reloadFromStorage();
    render();
    return { ok: false };
  }
}

function bindEvents() {
  // 顶部搜索：实时过滤（拼音）、Enter/按钮跳搜索引擎、Escape 恢复全量
  searchManager = createSearchManagerInstance();

  appEventsBinder = bindAppDomEvents({
    elements,
    getData: () => data,
    getState: () => ({ activeGroupId, openFolderId, settingsOpen: settingsStateCoordinator.isSettingsOpen() }),
    setState: (patch) => {
      if (patch.activeGroupId) activeGroupId = patch.activeGroupId;
      if (patch.openFolderId !== undefined) openFolderId = patch.openFolderId;
    },
    actions: {
      render,
      queuePersist,
      persistData,
      openAddModal,
      closeModal,
      openSettingsModal: () => settingsCtl?.openSettingsModal?.(),
      fetchRecentHistory: () => historyManager?.fetchRecentHistory?.(),
      setRecentItems: (items) => {
        recentItems = items;
      },
      touchPlacementContainer,
      getRootGroup,
      showTooltip: (text, x, y) => tooltipMgr?.showTooltip?.(text, x, y),
      hideTooltip: () => tooltipMgr?.hideTooltip?.(),
      closeContextMenu,
      getActiveGroup,
      getFolderPlacementContainer,
    },
    managers: {
      sidebarMgr,
      selectionMgr,
      openModeMgr,
      searchManager,
      folderMgr,
      keyboardNav,
      touchDrag,
      dragManager,
    },
    constants: {
      recentGroupId: RECENT_GROUP_ID,
    },
    t,
    rafThrottle,
    win: window,
    doc: document,
  });
}

(async () => {
  try {
    await init();
    bindEvents();
    // 标记完整初始化完成，诊断和冒烟测试据此确认事件已绑定。
    document.documentElement.dataset.homepageReady = "true";
  } catch (error) {
    console.error("homepage init failed", error);
    if (typeof window !== "undefined" && typeof window.__homepageRenderFatalError === "function") {
      window.__homepageRenderFatalError(
        "我的首页启动失败",
        error?.stack || error?.message || String(error || "未知错误"),
      );
    }
  }
})();
