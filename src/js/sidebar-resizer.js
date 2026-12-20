/** 侧栏宽度是本机显示偏好，拖动结束后单独保存，避免鼠标移动时反复写整库。 */
import { callExtensionApi, getChromeApi, storageArea } from "./shared-utils.js";

var HomepageSidebarResizer = (() => {
  const widthKey = "homepage_sidebar_width";
  // 默认宽度包含 20 像素滚动槽与 12 像素条目间距，保证条目可用宽度不小于旧版。
  const defaultWidth = 200;
  const minimumWidth = 132;
  const maximumWidth = 480;

  function createSidebarResizer({
    layout,
    handle,
    getSettings,
    t,
    onError = () => {},
    getStorage = () => storageArea(false),
    api = getChromeApi(),
    doc = document,
    win = window,
    logger = console,
  }) {
    let preferredWidth = defaultWidth;
    let currentWidth = defaultWidth;
    let dragging = null;
    let revision = 0;
    let writes = Promise.resolve();
    let started = false;

    function limit() {
      return Math.max(minimumWidth, Math.min(maximumWidth, (layout.clientWidth || win.innerWidth) - 260));
    }

    function apply() {
      currentWidth = Math.max(minimumWidth, Math.min(limit(), preferredWidth));
      layout.style.setProperty("--sidebar-width", `${currentWidth}px`);
      handle.setAttribute("aria-label", t("sidebar.resize"));
      handle.setAttribute("aria-valuemin", String(minimumWidth));
      handle.setAttribute("aria-valuemax", String(limit()));
      handle.setAttribute("aria-valuenow", String(currentWidth));
    }

    function save() {
      const value = preferredWidth;
      const area = getStorage();
      writes = writes
        .catch(() => {})
        .then(async () => {
          try {
            await callExtensionApi(api, area, "set", [{ [widthKey]: value }]);
            logger.info("[sidebar] 侧栏宽度已保存", { width: value });
          } catch (error) {
            logger.warn("[sidebar] 侧栏宽度保存失败", error?.message);
            onError();
          }
        });
      return writes;
    }

    function finish(event) {
      if (!dragging || event.pointerId !== dragging.id) return;
      const previous = dragging;
      dragging = null;
      doc.body.classList.remove("sidebar-resizing");
      if (event.type === "pointercancel" || event.type === "blur") preferredWidth = previous.preferred;
      else preferredWidth = currentWidth;
      apply();
      if (!["pointercancel", "blur"].includes(event.type)) void save();
      try {
        handle.releasePointerCapture?.(event.pointerId);
      } catch {
        /* 指针已由浏览器释放。 */
      }
    }

    function blur() {
      if (dragging) finish({ type: "blur", pointerId: dragging.id });
      handle.classList.remove("is-hovered");
    }

    function pointerEnter() {
      handle.classList.add("is-hovered");
    }
    function pointerLeave() {
      handle.classList.remove("is-hovered");
    }

    function pointerDown(event) {
      if (
        event.button !== 0 ||
        win.matchMedia?.("(max-width: 720px)").matches ||
        getSettings()?.sidebarCollapsed ||
        getSettings()?.sidebarHidden
      )
        return;
      event.preventDefault();
      revision++;
      dragging = { id: event.pointerId, x: event.clientX, width: currentWidth, preferred: preferredWidth };
      doc.body.classList.add("sidebar-resizing");
      try {
        handle.setPointerCapture?.(event.pointerId);
      } catch {
        /* 文档监听仍可完成拖动。 */
      }
    }

    function pointerMove(event) {
      if (!dragging || event.pointerId !== dragging.id) return;
      preferredWidth = Math.max(minimumWidth, Math.min(limit(), dragging.width + event.clientX - dragging.x));
      apply();
    }

    function keyDown(event) {
      const widths = { ArrowLeft: currentWidth - 10, ArrowRight: currentWidth + 10, Home: defaultWidth, End: limit() };
      if (!Object.hasOwn(widths, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      revision++;
      preferredWidth = Math.max(minimumWidth, Math.min(limit(), widths[event.key]));
      apply();
      void save();
    }

    function reset() {
      revision++;
      preferredWidth = defaultWidth;
      apply();
      void save();
    }

    async function start() {
      if (started) return;
      started = true;
      handle.addEventListener("pointerdown", pointerDown);
      handle.addEventListener("pointerenter", pointerEnter);
      handle.addEventListener("pointerleave", pointerLeave);
      handle.addEventListener("keydown", keyDown);
      handle.addEventListener("dblclick", reset);
      doc.addEventListener("pointermove", pointerMove);
      doc.addEventListener("pointerup", finish);
      doc.addEventListener("pointercancel", finish);
      win.addEventListener("resize", apply);
      win.addEventListener("blur", blur);
      apply();
      const initialRevision = revision;
      try {
        const saved = await callExtensionApi(api, getStorage(), "get", [widthKey]);
        if (!started || revision !== initialRevision) return;
        const width = Number(saved[widthKey]);
        if (Number.isFinite(width) && width >= minimumWidth && width <= maximumWidth) preferredWidth = width;
        apply();
      } catch (error) {
        logger.warn("[sidebar] 读取侧栏宽度失败", error?.message);
      }
    }

    function stop() {
      started = false;
      dragging = null;
      doc.body.classList.remove("sidebar-resizing");
      handle.removeEventListener("pointerdown", pointerDown);
      handle.removeEventListener("pointerenter", pointerEnter);
      handle.removeEventListener("pointerleave", pointerLeave);
      handle.classList.remove("is-hovered");
      handle.removeEventListener("keydown", keyDown);
      handle.removeEventListener("dblclick", reset);
      doc.removeEventListener("pointermove", pointerMove);
      doc.removeEventListener("pointerup", finish);
      doc.removeEventListener("pointercancel", finish);
      win.removeEventListener("resize", apply);
      win.removeEventListener("blur", blur);
    }

    return { start, stop, apply };
  }

  return { createSidebarResizer };
})();

export const createSidebarResizer = HomepageSidebarResizer.createSidebarResizer;
