import * as pdfjsLib from "./vendor/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).toString();

const PAGE_SIZE = 72;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;

const state = {
  items: [],
  defaultSorted: [],
  filtered: [],
  visible: PAGE_SIZE,
  query: "",
  sort: "relevance",
  view: "grid",
  instrument: "all",
};

const collator = new Intl.Collator("zh-Hans-CN", { sensitivity: "base", numeric: true });

const el = {
  search: document.getElementById("search"),
  searchForm: document.getElementById("searchbox"),
  clearSearch: document.getElementById("clear-search"),
  sort: document.getElementById("sort"),
  viewToggle: document.getElementById("view-toggle"),
  instFilter: document.getElementById("inst-filter"),
  results: document.getElementById("results"),
  sentinel: document.getElementById("sentinel"),
  worksTitle: document.getElementById("works-title"),
  statCount: document.getElementById("stat-count"),
  viewer: document.getElementById("viewer"),
  viewerShell: document.querySelector(".viewer-shell"),
  viewerTitle: document.getElementById("viewer-title"),
  viewerKicker: document.getElementById("viewer-kicker"),
  viewerDownload: document.getElementById("viewer-download"),
  viewerCopy: document.getElementById("viewer-copy"),
  viewerFullscreen: document.getElementById("viewer-fullscreen"),
  viewerSetlistBar: document.getElementById("viewer-setlist-bar"),
  setlistPrev: document.getElementById("setlist-prev"),
  setlistNext: document.getElementById("setlist-next"),
  setlistPos: document.getElementById("setlist-pos"),
  infoToggle: document.getElementById("info-toggle"),
  stage: document.getElementById("viewer-stage"),
  stageHint: document.getElementById("stage-hint"),
  canvas: document.getElementById("pdf-canvas"),
  image: document.getElementById("image-page"),
  pageLoading: document.getElementById("page-loading"),
  pageInput: document.getElementById("page-input"),
  pageTotal: document.getElementById("page-total"),
  pageStrip: document.getElementById("page-strip"),
  prevPage: document.getElementById("prev-page"),
  nextPage: document.getElementById("next-page"),
  zoomIn: document.getElementById("zoom-in"),
  zoomOut: document.getElementById("zoom-out"),
  zoomLabel: document.getElementById("zoom-label"),
  zoomFit: document.getElementById("zoom-fit"),
  infoComposer: document.getElementById("info-composer"),
  infoInstrument: document.getElementById("info-instrument"),
  infoPages: document.getElementById("info-pages"),
  infoSize: document.getElementById("info-size"),
  infoFormat: document.getElementById("info-format"),
  infoSource: document.getElementById("info-source"),
  infoTags: document.getElementById("info-tags"),
  viewTabs: [...document.querySelectorAll("[data-app-view]")],
  libraryView: document.getElementById("library-view"),
  setlistsView: document.getElementById("setlists-view"),
  setlistsList: document.getElementById("setlists-list"),
  setlistIndex: document.getElementById("setlist-index"),
  setlistDetail: document.getElementById("setlist-detail"),
  setlistCount: document.getElementById("setlist-count"),
  newSetlist: document.getElementById("new-setlist"),
  setlistModal: document.getElementById("setlist-modal"),
  setlistForm: document.getElementById("setlist-form"),
  setlistName: document.getElementById("setlist-name"),
  setlistDate: document.getElementById("setlist-date"),
  setlistVenue: document.getElementById("setlist-venue"),
  songPicker: document.getElementById("song-picker"),
  pickerSearch: document.getElementById("picker-search"),
  pickerResults: document.getElementById("picker-results"),
  pickerTabs: [...document.querySelectorAll("[data-picker-tab]")],
  pendingForm: document.getElementById("pending-form"),
  pendingTitle: document.getElementById("pending-title"),
  pendingComposer: document.getElementById("pending-composer"),
  addSetlistModal: document.getElementById("add-setlist-modal"),
  addSetlistList: document.getElementById("add-setlist-list"),
  addSetlistNew: document.getElementById("add-setlist-new"),
  viewerAddSetlist: document.getElementById("viewer-add-setlist"),
  uploadModal: document.getElementById("upload-modal"),
  uploadSetup: document.getElementById("upload-setup"),
  uploadMain: document.getElementById("upload-main"),
  uploadToken: document.getElementById("upload-token"),
  uploadSetupStatus: document.getElementById("upload-setup-status"),
  uploadSaveToken: document.getElementById("upload-save-token"),
  uploadDrop: document.getElementById("upload-drop"),
  uploadFiles: document.getElementById("upload-files"),
  uploadList: document.getElementById("upload-list"),
  uploadCommit: document.getElementById("upload-commit"),
  uploadForget: document.getElementById("upload-forget"),
  uploadStatus: document.getElementById("upload-status"),
  toast: document.getElementById("toast"),
};

let pdfDoc = null;
let pdfLoading = null;
let renderTask = null;
let current = null;
let pageNum = 1;
let zoom = 1;
let imageBaseWidth = 0;
let loadSeq = 0;
let renderSeq = 0;
let pdfPageSize = { w: 0, h: 0 };
let pendingAnchor = null;
let hintTimer = 0;
let lastFocus = null;
let wakeLock = null;
let viewerSetlist = null;
let preloadedImageUrl = "";
const coarsePointer = window.matchMedia("(pointer: coarse)");

/* ---------- utilities ---------- */

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));

const fold = (value) => String(value ?? "").normalize("NFKC").toLowerCase();
const squash = (value) => fold(value).replace(/[\s\-_.·•、，,。:：;；/\\|()[\]{}（）【】'"]+/g, "");

function tokenize(query) {
  return fold(query).split(/\s+/).map(squash).filter(Boolean);
}

function fmtBytes(bytes) {
  const value = Number(bytes) || 0;
  if (!value) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0;
  let size = value;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${index === 0 || size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`;
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function totalPages(item) {
  return Math.max(1, Number(item.pages) || (item.files ? item.files.length : 1) || 1);
}

function highlight(text, query) {
  const source = String(text ?? "");
  const needle = String(query ?? "").trim();
  if (!needle) return escapeHtml(source);
  const index = source.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return escapeHtml(source);
  return (
    escapeHtml(source.slice(0, index)) +
    "<mark>" +
    escapeHtml(source.slice(index, index + needle.length)) +
    "</mark>" +
    escapeHtml(source.slice(index + needle.length))
  );
}

const formatLabel = (item) => (item.format === "pdf" ? "PDF" : "图片");
const formatShort = (item) => (item.format === "pdf" ? "PDF" : "图片");

/* ---------- URL state ---------- */

function readUrlState() {
  const params = new URLSearchParams(location.search);
  state.query = params.get("q") || "";
  const sort = params.get("sort");
  state.sort = ["relevance", "title", "newest", "largest"].includes(sort) ? sort : "relevance";
  const view = params.get("view");
  state.view = view === "list" || view === "grid" ? view : localStorage.getItem("puji-view") === "list" ? "list" : "grid";
  const inst = params.get("inst");
  state.instrument = ["all", "简谱", "吉他谱", "other"].includes(inst) ? inst : "all";
  el.search.value = state.query;
  el.sort.value = state.sort;
  el.clearSearch.hidden = !state.query;
  setViewButtons();
  setInstButtons();
}

function updateUrlState() {
  const params = new URLSearchParams();
  if (state.query) params.set("q", state.query);
  if (state.sort !== "relevance") params.set("sort", state.sort);
  if (state.view !== "grid") params.set("view", state.view);
  if (state.instrument !== "all") params.set("inst", state.instrument);
  const search = params.toString();
  history.replaceState(null, "", `${location.pathname}${search ? `?${search}` : ""}${location.hash}`);
}

function setInstButtons() {
  if (!el.instFilter) return;
  el.instFilter.querySelectorAll("button[data-inst]").forEach((button) => {
    const active = button.dataset.inst === state.instrument;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function matchesInstrument(item, inst) {
  if (!inst || inst === "all") return true;
  const value = String(item.instrument || "").trim();
  if (inst === "简谱") return value === "简谱";
  if (inst === "吉他谱") return value === "吉他谱";
  return value !== "简谱" && value !== "吉他谱";
}

function setViewButtons() {
  el.viewToggle.querySelectorAll("button").forEach((button) => {
    const active = button.dataset.view === state.view;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  el.results.classList.toggle("grid", state.view === "grid");
  el.results.classList.toggle("list", state.view === "list");
}

/* ---------- data ---------- */

function prepareItem(item) {
  item._titleFold = squash(item.title);
  item._composerFold = squash(item.composer);
  item._folderFold = squash([item.category, item.folder, item.instrument, (item.tags || []).join(" ")].join(" "));
  item._py = String(item.search?.py || "").toLowerCase();
  item._pyi = String(item.search?.pyi || "").toLowerCase();
  item._titlePy = String(item.search?.titlePy || "").toLowerCase();
  item._titlePyi = String(item.search?.titlePyi || "").toLowerCase();
  item._titleSimp = squash(item.search?.titleSimp || "");
  item._titleTrad = squash(item.search?.titleTrad || "");
  item._simp = squash(item.search?.simp || "");
  item._trad = squash(item.search?.trad || "");
  item._hay = squash([
    item.title,
    item.composer,
    item.category,
    item.folder,
    item.instrument,
    (item.tags || []).join(" "),
    (item.aliases || []).join(" "),
    item.source,
    item.search?.simp,
    item.search?.trad,
  ].join(" "));
  item._bytes = Number(item.bytes) || 0;
  item._date = Date.parse(item.modified) || 0;
  item._score = 0;
  return item;
}

function scoreItem(item, tokens) {
  let total = 0;
  for (const token of tokens) {
    let best = 0;
    if (item._titleFold === token) best = 1200;
    else if (item._titleFold.startsWith(token)) best = 720;
    else if (item._titleFold.includes(token)) best = 540;
    else if (item._titleSimp.includes(token)) best = 560;
    else if (item._titleTrad.includes(token)) best = 550;
    else if (item._titlePyi.startsWith(token)) best = 470;
    else if (item._titlePy.startsWith(token)) best = 450;
    else if (item._pyi.includes(token)) best = 400;
    else if (item._py.includes(token)) best = 360;
    else if (item._composerFold.includes(token)) best = 280;
    else if (item._folderFold.includes(token)) best = 200;
    else if (item._simp.includes(token) || item._trad.includes(token)) best = 140;
    else if (item._hay.includes(token)) best = 120;
    else return -1;
    total += best;
  }
  if (tokens.length && item._titleFold === tokens.join("")) total += 400;
  return total;
}

function applyFilters() {
  const tokens = tokenize(state.query);
  const base = state.defaultSorted.length === state.items.length ? state.defaultSorted : state.items;
  let result;

  if (!tokens.length && (state.sort === "relevance" || state.sort === "title")) {
    result = state.instrument === "all"
      ? base.slice()
      : base.filter((item) => matchesInstrument(item, state.instrument));
  } else {
    const list = base
      .filter((item) => matchesInstrument(item, state.instrument))
      .map((item) => ({ item, score: tokens.length ? scoreItem(item, tokens) : 0 }))
      .filter((entry) => entry.score >= 0);

    const sorters = {
      relevance: (a, b) => (b.score - a.score) || collator.compare(a.item.title, b.item.title),
      title: (a, b) => collator.compare(a.item.title, b.item.title),
      newest: (a, b) => (b.item._date - a.item._date) || collator.compare(a.item.title, b.item.title),
      largest: (a, b) => (b.item._bytes - a.item._bytes) || collator.compare(a.item.title, b.item.title),
    };

    list.sort(sorters[state.sort] || sorters.relevance);
    result = list.map((entry) => {
      entry.item._score = entry.score;
      return entry.item;
    });
  }

  state.filtered = result;
  state.visible = PAGE_SIZE;
  renderResults();
  updateWorksTitle();
  el.statCount.textContent = `${state.filtered.length}`;
  updateUrlState();
}

function updateWorksTitle() {
  el.worksTitle.innerHTML = state.query
    ? "搜索结果"
    : "全部曲谱";
}

/* ---------- results ---------- */

function cardMarkup(item) {
  const sub = item.composer || "未标注歌手";
  const pages = item.pages ? `${item.pages} 页` : "—";
  const instLabel = item.instrument || formatShort(item);
  const keyTag = (item.tags || []).find((tag) => /调$/.test(tag));

  return `<button class="work-card" type="button" data-id="${escapeHtml(item.id)}" aria-label="预览 ${escapeHtml(item.title)}">
    <span class="work-cover">
      <img src="${escapeHtml(item.thumb)}" alt="" loading="lazy" decoding="async">
      <span class="work-open" aria-hidden="true">看谱</span>
    </span>
    <span class="work-caption">
      <span class="work-title">${highlight(item.title, state.query)}</span>
      <span class="work-sub">${highlight(sub, state.query)}</span>
      <span class="work-meta"><span class="work-fmt">${escapeHtml(instLabel)}</span>${keyTag ? `<span class="work-key">${escapeHtml(keyTag)}</span>` : ""}<span>${escapeHtml(pages)}</span><span class="work-size">${fmtBytes(item._bytes)}</span></span>
    </span>
  </button>`;
}

function emptyMarkup() {
  if (!state.items.length) {
    return `<div class="state">
      <h2>曲谱库没加载上</h2>
      <p>检查一下网络再刷新。也可以先点「上传曲谱」补几份。</p>
    </div>`;
  }
  return `<div class="state">
    <h2>${state.query ? `没有找到「${escapeHtml(state.query)}」` : "没有可显示的曲谱"}</h2>
    <p>换个歌名、歌手，或者用拼音、首字母试试。</p>
    <button type="button" class="state-action" data-action="clear">清空搜索</button>
  </div>`;
}

function attachImageFallbacks() {
  el.results.querySelectorAll(".work-cover img").forEach((image) => {
    image.addEventListener("error", () => {
      image.remove();
      const parent = image.parentElement;
      if (parent && !parent.querySelector(".fallback")) {
        const fallback = document.createElement("span");
        fallback.className = "fallback";
        fallback.textContent = "无封面";
        fallback.setAttribute("aria-hidden", "true");
        parent.appendChild(fallback);
      }
    }, { once: true });
  });
}

function renderResults() {
  el.results.classList.toggle("grid", state.view === "grid");
  el.results.classList.toggle("list", state.view === "list");
  el.results.setAttribute("aria-busy", "false");

  if (!state.filtered.length) {
    el.results.innerHTML = emptyMarkup();
    el.sentinel.hidden = true;
    return;
  }

  const slice = state.filtered.slice(0, state.visible);
  const listHead = state.view === "list"
    ? `<div class="list-head" aria-hidden="true"><span></span><span>曲名</span><span>歌手</span><span>页数 · 大小</span></div>`
    : "";
  el.results.innerHTML = listHead + slice.map(cardMarkup).join("");
  el.sentinel.hidden = state.visible >= state.filtered.length;
  attachImageFallbacks();
}

/* ---------- viewer ---------- */

function setHash() {
  if (!current) return;
  const hash = `#s=${encodeURIComponent(current.id)}${pageNum > 1 ? `&p=${pageNum}` : ""}`;
  history.replaceState(null, "", `${location.pathname}${location.search}${hash}`);
}

function clearHash() {
  history.replaceState(null, "", `${location.pathname}${location.search}`);
}

function destroyPdf() {
  renderSeq += 1;
  pendingAnchor = null;
  pdfPageSize = { w: 0, h: 0 };
  if (renderTask) {
    try { renderTask.cancel(); } catch { /* already finished */ }
    renderTask = null;
  }
  if (pdfDoc) {
    pdfDoc.destroy();
    pdfDoc = null;
  }
  pdfLoading = null;
}

function fillInfo(item) {
  el.viewerTitle.textContent = item.title;
  el.viewerKicker.textContent = [item.category, item.instrument].filter(Boolean).join(" · ") || "曲谱";
  el.infoComposer.textContent = item.composer || "未标注";
  el.infoInstrument.textContent = item.instrument || "未标注";
  el.infoPages.textContent = `${totalPages(item)} 页`;
  el.infoSize.textContent = fmtBytes(item._bytes);
  el.infoFormat.textContent = formatLabel(item);
  el.infoSource.textContent = item.source || "—";
  el.infoTags.innerHTML = (item.tags || []).map((tag) => `<button type="button" class="info-tag" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`).join("");
}

function renderPageStrip() {
  if (!current) return;
  const total = totalPages(current);
  if (el.pageStrip.dataset.total !== String(total)) {
    el.pageStrip.dataset.total = String(total);
    el.pageStrip.hidden = total <= 1;
    el.pageStrip.innerHTML = Array.from({ length: total }, (_, index) => {
      const page = index + 1;
      return `<button type="button" data-page="${page}" aria-label="第 ${page} 页">${page}</button>`;
    }).join("");
  }
  el.pageStrip.querySelectorAll("button").forEach((button) => {
    button.classList.toggle("active", Number(button.dataset.page) === pageNum);
  });
  if (el.pageStrip.dataset.active !== String(pageNum)) {
    el.pageStrip.dataset.active = String(pageNum);
    const active = el.pageStrip.querySelector("button.active");
    if (active) {
      el.pageStrip.scrollTo({
        left: active.offsetLeft - el.pageStrip.clientWidth / 2 + active.offsetWidth / 2,
        behavior: "smooth",
      });
    }
  }
}

function updatePageUi() {
  if (!current) return;
  const total = totalPages(current);
  el.pageInput.value = String(pageNum);
  el.pageInput.max = String(total);
  el.pageTotal.textContent = String(total);
  el.prevPage.disabled = pageNum <= 1;
  el.nextPage.disabled = pageNum >= total;
  el.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;

  const isImage = current.format === "image";
  const file = isImage ? current.files[pageNum - 1] : current.files[0];
  el.viewerDownload.href = file;
  if (isImage) {
    const extension = (file.split(".").pop() || "jpg").toLowerCase();
    el.viewerDownload.download = `${current.title}-${String(pageNum).padStart(2, "0")}.${extension}`;
  } else {
    el.viewerDownload.download = `${current.title}.pdf`;
  }
  renderPageStrip();
}

function stageInnerSize() {
  const style = getComputedStyle(el.stage);
  const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  // 量可用尺寸时临时隐藏滚动条，避免放大/缩小时滚动条占位让整页适配忽大忽小
  const prevOverflow = el.stage.style.overflow;
  el.stage.style.overflow = "hidden";
  const width = el.stage.clientWidth;
  const height = el.stage.clientHeight;
  el.stage.style.overflow = prevOverflow;
  return {
    width: Math.max(160, width - padX),
    height: Math.max(160, height - padY),
  };
}

async function renderPdfPage(token, offscreen = false) {
  if (!pdfDoc) return;
  const seq = ++renderSeq;
  const page = await pdfDoc.getPage(pageNum);
  if (token !== loadSeq || seq !== renderSeq) return;

  const baseViewport = page.getViewport({ scale: 1 });
  pdfPageSize = { w: baseViewport.width, h: baseViewport.height };
  const inner = stageInnerSize();
  const fitScale = Math.min(inner.width / baseViewport.width, inner.height / baseViewport.height);
  const scale = fitScale * zoom;
  const cssW = Math.max(1, Math.floor(baseViewport.width * scale));
  const cssH = Math.max(1, Math.floor(baseViewport.height * scale));
  // 平板高分屏按设备像素渲染保清晰；同时限制单页总像素，避免放大后 canvas 超出移动端内存
  const pixelBudget = 12_000_000;
  const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5, Math.sqrt(pixelBudget / (cssW * cssH))));
  const viewport = page.getViewport({ scale: scale * dpr });
  const targetW = Math.max(1, Math.floor(viewport.width));
  const targetH = Math.max(1, Math.floor(viewport.height));
  const styleW = `${Math.max(1, Math.floor(viewport.width / dpr))}px`;
  const styleH = `${Math.max(1, Math.floor(viewport.height / dpr))}px`;

  if (renderTask) {
    try { renderTask.cancel(); } catch { /* already finished */ }
  }

  const useOffscreen = offscreen && !el.canvas.hidden;
  const buffer = useOffscreen ? document.createElement("canvas") : el.canvas;
  buffer.width = targetW;
  buffer.height = targetH;
  if (!useOffscreen) {
    el.canvas.style.width = styleW;
    el.canvas.style.height = styleH;
  }

  const context = buffer.getContext("2d", { alpha: false });
  renderTask = page.render({ canvasContext: context, viewport });
  try {
    await renderTask.promise;
  } catch (error) {
    if (error?.name === "RenderingCancelledException") return;
    throw error;
  }
  if (token !== loadSeq || seq !== renderSeq) return;

  if (useOffscreen) {
    el.canvas.width = targetW;
    el.canvas.height = targetH;
    el.canvas.style.width = styleW;
    el.canvas.style.height = styleH;
    el.canvas.getContext("2d", { alpha: false }).drawImage(buffer, 0, 0);
  }
  el.canvas.hidden = false;
  el.pageLoading.classList.remove("is-overlay");
  el.pageLoading.hidden = true;
  if (zoom <= 1.02) {
    el.stage.scrollTop = 0;
    el.stage.scrollLeft = 0;
  }
  consumePendingAnchor();
  if (pageNum < totalPages(current)) {
    pdfDoc.getPage(pageNum + 1).catch(() => {});
  }
}

function layoutImage() {
  if (!el.image.naturalWidth) return;
  const inner = stageInnerSize();
  const base = Math.min(
    el.image.naturalWidth,
    inner.width,
    inner.height * el.image.naturalWidth / el.image.naturalHeight
  );
  imageBaseWidth = base;
  el.image.style.width = `${Math.round(base * zoom)}px`;
  el.image.style.height = "auto";
}

/* 缩放 / 平移时保持屏幕上的锚点不动（平板双指缩放、双击放大、按钮缩放、桌面双击都走这里） */

function activeNode() {
  if (!current) return null;
  return current.format === "pdf" ? el.canvas : el.image;
}

function captureAnchorAt(clientX, clientY) {
  const node = activeNode();
  if (!node || node.hidden) return null;
  const r = node.getBoundingClientRect();
  const s = el.stage.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return {
    px: clamp((clientX - r.left) / r.width, 0, 1),
    py: clamp((clientY - r.top) / r.height, 0, 1),
    vx: clientX - s.left,
    vy: clientY - s.top,
  };
}

function viewportCenterAnchor() {
  const s = el.stage.getBoundingClientRect();
  return captureAnchorAt(s.left + s.width / 2, s.top + s.height / 2);
}

function applyAnchor(anchor) {
  if (!anchor) return;
  const node = activeNode();
  if (!node || node.hidden) return;
  // 滚动条出现会改变居中位置，迭代两次让锚点落回原位
  for (let i = 0; i < 2; i += 1) {
    const r = node.getBoundingClientRect();
    const s = el.stage.getBoundingClientRect();
    const dx = (r.left + anchor.px * r.width) - (s.left + anchor.vx);
    const dy = (r.top + anchor.py * r.height) - (s.top + anchor.vy);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) break;
    el.stage.scrollLeft += dx;
    el.stage.scrollTop += dy;
  }
}

function consumePendingAnchor() {
  if (!pendingAnchor) return;
  const anchor = pendingAnchor;
  pendingAnchor = null;
  applyAnchor(anchor);
}

function fitWidthZoom() {
  if (!current) return 1;
  const inner = stageInnerSize();
  if (current.format === "pdf") {
    if (!pdfPageSize.w) return 1;
    const fitScale = Math.min(inner.width / pdfPageSize.w, inner.height / pdfPageSize.h);
    return clamp(inner.width / pdfPageSize.w / fitScale, ZOOM_MIN, ZOOM_MAX);
  }
  const nw = el.image.naturalWidth;
  const nh = el.image.naturalHeight;
  if (!nw || !nh) return 1;
  const base = Math.min(nw, inner.width, inner.height * nw / nh);
  return clamp(Math.min(nw, inner.width) / base, ZOOM_MIN, ZOOM_MAX);
}

function toggleZoomAt(clientX, clientY) {
  const anchor = captureAnchorAt(clientX, clientY);
  if (zoom > 1.05) {
    setZoom(1, anchor);
    return;
  }
  // 整页 → 适合宽度（接近宽度时改为放大到 2 倍）
  const widthZoom = fitWidthZoom();
  const target = widthZoom > 1.15 ? Math.min(widthZoom, 2.6) : 2;
  setZoom(target, anchor);
}

function toggleFitWidth() {
  const target = fitWidthZoom();
  if (Math.abs(zoom - target) > 0.08) setZoom(target);
  else setZoom(1);
}

async function acquireWakeLock() {
  if (!("wakeLock" in navigator) || el.viewer.hidden) return;
  try {
    if (wakeLock && !wakeLock.released) return;
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; }, { once: true });
  } catch {
    /* unsupported or denied */
  }
}

function releaseWakeLock() {
  if (!wakeLock) return;
  try { wakeLock.release().catch(() => {}); } catch { /* ignore */ }
  wakeLock = null;
}

function renderViewerSetlistBar() {
  if (!el.viewerSetlistBar) return;
  if (!viewerSetlist || !viewerSetlist.items.length) {
    el.viewerSetlistBar.hidden = true;
    return;
  }
  const item = viewerSetlist.items[viewerSetlist.pos];
  const noteText = item?.note ? ` · ${item.note}` : "";
  el.viewerSetlistBar.hidden = false;
  el.setlistPos.textContent = `${viewerSetlist.pos + 1}/${viewerSetlist.items.length} · ${item?.title || ""}${noteText}`;
  el.setlistPrev.disabled = viewerSetlist.pos <= 0;
  el.setlistNext.disabled = viewerSetlist.pos >= viewerSetlist.items.length - 1;
}

function stepViewerSetlist(delta) {
  if (!viewerSetlist) return;
  const targetPos = viewerSetlist.pos + delta;
  if (targetPos < 0 || targetPos >= viewerSetlist.items.length) return;
  viewerSetlist.pos = targetPos;
  const entry = viewerSetlist.items[targetPos];
  openViewer(entry.scoreId, 1, null, true);
}

function buildViewerSetlist(sl, targetScoreId = null) {
  if (!sl) return null;
  const playable = [];
  for (const item of sl.items) {
    if (item.kind !== "score") continue;
    const score = state.items.find((candidate) => candidate.id === item.scoreId);
    if (!score) continue;
    playable.push({ scoreId: score.id, title: score.title, note: item.note || "" });
  }
  if (!playable.length) return null;
  const found = targetScoreId ? playable.findIndex((entry) => entry.scoreId === targetScoreId) : 0;
  return { items: playable, pos: found >= 0 ? found : 0 };
}

async function downloadCurrentScore(event) {
  if (!current) return;
  event.preventDefault();
  const url = el.viewerDownload.href;
  const filename = el.viewerDownload.download || `${current.title}.${current.format === "pdf" ? "pdf" : "webp"}`;
  if (el.viewerDownload.dataset.busy === "1") return;
  const originalHtml = el.viewerDownload.innerHTML;
  el.viewerDownload.dataset.busy = "1";
  el.viewerDownload.textContent = "下载中…";
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
  } catch (error) {
    console.warn("下载失败，改用新窗口打开", error);
    window.open(url, "_blank", "noopener");
    toast("已在新窗口打开，可另存为");
  } finally {
    delete el.viewerDownload.dataset.busy;
    el.viewerDownload.innerHTML = originalHtml;
  }
}

function relayoutViewer() {
  if (!current || el.viewer.hidden) return;
  if (current.format === "pdf") {
    if (pdfDoc) renderPdfPage(loadSeq).catch(showViewerError);
  } else if (el.image.naturalWidth) {
    layoutImage();
  }
}

function setChromeHidden(hidden) {
  const shell = el.viewerShell;
  if (hidden === shell.classList.contains("chrome-hidden")) return;
  shell.classList.toggle("chrome-hidden", hidden);
  if (hidden && el.stageHint) {
    el.stageHint.classList.remove("show");
    el.stageHint.hidden = true;
  }
  window.setTimeout(relayoutViewer, 60);
}

function showStageHint() {
  if (!el.stageHint || !coarsePointer.matches) return;
  el.stageHint.hidden = false;
  requestAnimationFrame(() => el.stageHint.classList.add("show"));
  window.clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => {
    el.stageHint.classList.remove("show");
    window.setTimeout(() => { el.stageHint.hidden = true; }, 350);
  }, 3200);
}

async function loadCurrent(sameScore = false) {
  if (!current) return;
  const token = ++loadSeq;
  pendingAnchor = null;
  const keepVisible = sameScore && (!el.canvas.hidden || !el.image.hidden);
  el.pageLoading.hidden = false;
  el.pageLoading.classList.toggle("is-overlay", keepVisible);
  el.pageLoading.textContent = "载入中…";
  if (!keepVisible) {
    el.canvas.hidden = true;
    el.image.hidden = true;
    el.image.removeAttribute("src");
    el.stage.scrollTop = 0;
    el.stage.scrollLeft = 0;
  }

  if (current.format === "pdf") {
    try {
      if (!pdfDoc) {
        pdfLoading = pdfjsLib.getDocument({
          url: current.files[0],
          cMapUrl: new URL("./vendor/cmaps/", import.meta.url).href,
          cMapPacked: true,
          standardFontDataUrl: new URL("./vendor/standard_fonts/", import.meta.url).href,
          wasmUrl: new URL("./vendor/wasm/", import.meta.url).href,
          iccUrl: new URL("./vendor/iccs/", import.meta.url).href,
        });
        pdfDoc = await pdfLoading.promise;
      }
      if (token !== loadSeq) return;
      await renderPdfPage(token, keepVisible);
    } catch (error) {
      if (token !== loadSeq) return;
      showViewerError(error);
    }
  } else {
    const source = current.files[pageNum - 1];
    const preloadNext = () => {
      if (pageNum < current.files.length) {
        const nextUrl = current.files[pageNum];
        if (nextUrl && nextUrl !== preloadedImageUrl) {
          preloadedImageUrl = nextUrl;
          const nextImg = new Image();
          nextImg.src = nextUrl;
        }
      }
    };
    if (keepVisible) {
      const loader = new Image();
      loader.onload = () => {
        if (token !== loadSeq) return;
        el.image.onload = null;
        el.image.onerror = null;
        el.image.src = source;
        el.image.hidden = false;
        el.canvas.hidden = true;
        el.pageLoading.classList.remove("is-overlay");
        el.pageLoading.hidden = true;
        layoutImage();
        if (zoom <= 1.02) {
          el.stage.scrollTop = 0;
          el.stage.scrollLeft = 0;
        }
        preloadNext();
      };
      loader.onerror = () => {
        if (token !== loadSeq) return;
        showViewerError(new Error("图片没加载出来"));
      };
      loader.src = source;
    } else {
      const image = el.image;
      image.onload = () => {
        if (token !== loadSeq) return;
        el.pageLoading.classList.remove("is-overlay");
        el.pageLoading.hidden = true;
        image.hidden = false;
        layoutImage();
        preloadNext();
      };
      image.onerror = () => {
        if (token !== loadSeq) return;
        showViewerError(new Error("图片没加载出来"));
      };
      image.src = source;
    }
  }
}

function showViewerError(error) {
  el.pageLoading.hidden = false;
  el.pageLoading.classList.toggle("is-overlay", !el.canvas.hidden || !el.image.hidden);
  el.pageLoading.textContent = "谱面没加载出来，可以下载后查看";
  console.error(error);
}

function goPage(nextPage) {
  if (!current) return;
  const target = clamp(Number(nextPage) || 1, 1, totalPages(current));
  if (target === pageNum) {
    el.pageInput.value = String(pageNum);
    return;
  }
  pageNum = target;
  updatePageUi();
  setHash();
  loadCurrent(true);
}

function setZoom(nextZoom, anchor) {
  const target = clamp(Math.round(nextZoom * 100) / 100, ZOOM_MIN, ZOOM_MAX);
  if (Math.abs(target - zoom) < 0.001) {
    el.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    return;
  }
  const keep = anchor === undefined ? viewportCenterAnchor() : anchor;
  zoom = target;
  el.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  if (!current) return;
  pendingAnchor = keep;
  if (current.format === "pdf") {
    if (pdfDoc) renderPdfPage(loadSeq).catch(showViewerError);
  } else if (el.image.naturalWidth) {
    layoutImage();
    consumePendingAnchor();
  } else {
    pendingAnchor = null;
  }
}

function openViewer(id, targetPage = 1, trigger = null, keepSetlist = false) {
  const item = state.items.find((candidate) => candidate.id === id);
  if (!item) return;

  if (!keepSetlist) viewerSetlist = null;

  if (!current || current.id !== item.id) {
    destroyPdf();
    current = item;
    preloadedImageUrl = "";
    zoom = 1;
    el.zoomLabel.textContent = "100%";
    pageNum = clamp(Number(targetPage) || 1, 1, totalPages(item));
    if (trigger || !lastFocus) lastFocus = trigger || document.activeElement;
    fillInfo(item);
  } else {
    pageNum = clamp(Number(targetPage) || pageNum, 1, totalPages(item));
  }

  el.viewerShell.classList.remove("show-info", "chrome-hidden");
  el.infoToggle.setAttribute("aria-expanded", "false");
  el.viewer.hidden = false;
  document.body.classList.add("viewer-open");
  renderViewerSetlistBar();
  updatePageUi();
  setHash();
  loadCurrent(false);
  showStageHint();
  acquireWakeLock();
  if (!keepSetlist) {
    el.viewer.querySelector(".viewer-head .icon-btn")?.focus({ preventScroll: true });
  }
}

function closeViewer() {
  if (el.viewer.hidden) return;
  el.viewer.hidden = true;
  document.body.classList.remove("viewer-open");
  el.viewerShell.classList.remove("show-info", "chrome-hidden");
  if (document.fullscreenElement === el.viewerShell) {
    document.exitFullscreen?.().catch(() => {});
  }
  releaseWakeLock();
  viewerSetlist = null;
  renderViewerSetlistBar();
  if (el.stageHint) {
    el.stageHint.classList.remove("show");
    el.stageHint.hidden = true;
  }
  window.clearTimeout(hintTimer);
  clearHash();
  destroyPdf();
  current = null;
  if (lastFocus && typeof lastFocus.focus === "function") {
    lastFocus.focus({ preventScroll: true });
  }
  lastFocus = null;
}

/* ---------- setlists ---------- */

const SETLISTS_KEY = "beike-setlists-v1";
const SEEDED_KEY = "beike-setlists-seeded";
const SEED_SONGS = [
  ["孙燕姿", "遇见"],
  ["梁静茹", "宁夏"],
  ["莫文蔚", "这世界那么多人"],
  ["刘若英", "后来"],
  ["田馥甄", "小幸运"],
  ["陈绮贞", "旅行的意义"],
  ["孙燕姿", "我怀念的"],
  ["梁静茹", "暖暖"],
  ["莫文蔚", "慢慢喜欢你"],
  ["周杰伦", "晴天"],
  ["郭采洁", "答案"],
  ["杨丞琳", "雨爱"],
];

const setlistState = {
  items: [],
  currentId: null,
  shared: null,
  appView: "library",
  linkIndex: null,
  pickerTab: "library",
  addScoreId: null,
  newSetlistScoreId: null,
};

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeKey(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\-_.·•、，,。:：;；/\\|()[\]{}（）【】'"]+/g, "");
}

function updateSetlistCount() {
  const count = setlistState.items.length;
  el.setlistCount.textContent = String(count);
  el.setlistCount.hidden = count === 0;
}

function loadSetlists() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETLISTS_KEY) || "[]");
    if (!Array.isArray(parsed)) return;
    setlistState.items = parsed
      .filter((sl) => sl && typeof sl.id === "string" && typeof sl.name === "string" && Array.isArray(sl.items))
      .map((sl) => ({
        ...sl,
        items: sl.items.filter((it) => it && (it.kind === "score" || it.kind === "pending")),
      }));
  } catch (error) {
    console.warn("读取歌单失败", error);
  }
  updateSetlistCount();
}

function saveSetlists() {
  try {
    localStorage.setItem(SETLISTS_KEY, JSON.stringify(setlistState.items));
  } catch (error) {
    toast("歌单没存上，浏览器存储可能满了");
    console.error(error);
  }
  updateSetlistCount();
}

function currentSetlist() {
  if (setlistState.shared) return setlistState.shared;
  return setlistState.items.find((sl) => sl.id === setlistState.currentId) || null;
}

function setAppView(view) {
  setlistState.appView = view;
  document.body.classList.toggle("app-setlists", view === "setlists");
  el.libraryView.hidden = view !== "library";
  el.setlistsView.hidden = view !== "setlists";
  el.viewTabs.forEach((tab) => {
    const active = tab.dataset.appView === view;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  if (view === "setlists") {
    const sl = currentSetlist();
    if (sl) renderSetlistDetail();
    else renderSetlistIndex();
  }
}

function renderSetlistIndex() {
  setlistState.currentId = null;
  setlistState.shared = null;
  el.setlistIndex.hidden = false;
  el.setlistDetail.hidden = true;
  el.setlistDetail.innerHTML = "";
  const setlists = setlistState.items.slice().sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  if (!setlists.length) {
    el.setlistsList.innerHTML = `<div class="empty-setlists">
      <h2>还没有歌单</h2>
      <p>建一个演出歌单，把要演的谱按顺序排进去。</p>
      <button class="btn-dark" type="button" data-empty-new>新建歌单</button>
    </div>`;
    return;
  }
  el.setlistsList.innerHTML = setlists.map(setlistCardMarkup).join("");
}

function setlistCardMarkup(sl) {
  const available = sl.items.filter((item) => item.kind === "score" && state.items.some((candidate) => candidate.id === item.scoreId)).length;
  const pendingCount = sl.items.length - available;
  const date = sl.date || "未定日期";
  const venue = sl.venue || "未填场地";
  return `<article class="setlist-card">
    <button class="setlist-open" type="button" data-open-setlist="${escapeHtml(sl.id)}">
      <span class="setlist-date">${escapeHtml(date)}</span>
      <h2>${escapeHtml(sl.name)}</h2>
      <p>${escapeHtml(venue)} · ${sl.items.length} 首${pendingCount ? ` · ${pendingCount} 待补` : ""}</p>
    </button>
    <div class="setlist-actions">
      <button class="mini-btn" type="button" data-open-setlist="${escapeHtml(sl.id)}">打开</button>
      <button class="mini-btn" type="button" data-share-setlist="${escapeHtml(sl.id)}">分享</button>
      <button class="mini-btn danger" type="button" data-delete-setlist="${escapeHtml(sl.id)}">删除</button>
    </div>
  </article>`;
}

function renderSetlistDetail() {
  const sl = currentSetlist();
  if (!sl) {
    renderSetlistIndex();
    return;
  }
  el.setlistIndex.hidden = true;
  el.setlistDetail.hidden = false;
  const shared = Boolean(setlistState.shared);
  const scoreCount = sl.items.filter((item) => item.kind === "score" && state.items.some((candidate) => candidate.id === item.scoreId)).length;
  const pendingCount = sl.items.length - scoreCount;
  const actions = shared
    ? `<button class="btn-dark" type="button" data-play-setlist ${scoreCount ? "" : "disabled"}>开始演谱</button>
       <button class="btn-line" type="button" data-import-shared>导入到我的歌单</button>
       <button class="btn-line" type="button" data-print-setlist>打印</button>`
    : `<button class="btn-dark" type="button" data-play-setlist ${scoreCount ? "" : "disabled"}>开始演谱</button>
       <button class="btn-line" type="button" data-add-song>添加曲谱</button>
       <button class="btn-line" type="button" data-share-current>分享</button>
       <button class="btn-line" type="button" data-print-setlist>打印</button>
       <button class="btn-line danger" type="button" data-delete-current>删除</button>`;

  el.setlistDetail.innerHTML = `<div class="detail-head">
    <div class="detail-top">
      <button class="detail-back" type="button" data-back-setlists>全部歌单</button>
      <div class="detail-actions">${actions}</div>
    </div>
    <input class="detail-title-input" data-detail-field="name" value="${escapeHtml(sl.name)}" aria-label="歌单名称" ${shared ? "disabled" : ""}>
    <div class="detail-meta">
      <label>日期 <input type="date" data-detail-field="date" value="${escapeHtml(sl.date || "")}" ${shared ? "disabled" : ""}></label>
      <label>场地 <input data-detail-field="venue" value="${escapeHtml(sl.venue || "")}" placeholder="未填场地" ${shared ? "disabled" : ""}></label>
      <span class="detail-count">${sl.items.length} 首${pendingCount ? ` · ${pendingCount} 待补` : ""}</span>
    </div>
  </div>
  <div class="setlist-items">
    ${sl.items.length ? sl.items.map((item, index) => setlistItemMarkup(item, index, shared)).join("") : `<div class="setlist-empty">还没有曲谱。${shared ? "" : "点「添加曲谱」从曲库挑，或者手动加一首待补谱。"}</div>`}
  </div>`;
}

function setlistItemMarkup(item, index, shared) {
  const score = item.kind === "score" ? state.items.find((candidate) => candidate.id === item.scoreId) : null;
  const missing = item.kind === "score" && !score;
  const title = score ? score.title : (item.title || (item.kind === "pending" ? item.title : "曲谱已移除"));
  const sub = score
    ? `${item.composer || score.composer || "未标注歌手"} · ${formatLabel(score)} ${totalPages(score)} 页`
    : item.kind === "pending"
      ? (item.composer || "待补谱")
      : (item.composer ? `${item.composer} · 曲谱已移除` : "曲谱已移除，可以重新挂谱");
  const cover = score
    ? `<span class="item-cover"><img src="${escapeHtml(score.thumb)}" alt="" loading="lazy"></span>`
    : `<span class="item-cover pending-cover" aria-hidden="true"></span>`;
  const open = score
    ? `<button class="mini-btn" type="button" data-open-score="${escapeHtml(score.id)}">看谱</button>`
    : (!shared && (item.kind === "pending" || missing) ? `<button class="mini-btn" type="button" data-item-link="${index}">挂谱</button>` : "");
  const status = item.kind === "pending" ? "待补谱" : missing ? "已移除" : "";
  const note = item.note ? `<span class="item-note">${escapeHtml(item.note)}</span>` : "";
  const edits = shared ? "" : `
    <button class="mini-btn" type="button" data-item-note="${index}">备注</button>
    <button class="mini-btn" type="button" data-item-up="${index}" ${index === 0 ? "disabled" : ""} aria-label="上移">↑</button>
    <button class="mini-btn" type="button" data-item-down="${index}" ${index === (currentSetlist()?.items.length || 1) - 1 ? "disabled" : ""} aria-label="下移">↓</button>
    <button class="mini-btn danger" type="button" data-item-remove="${index}">移除</button>`;
  return `<div class="setlist-item${item.kind === "pending" || missing ? " pending" : ""}">
    <span class="item-index">${String(index + 1).padStart(2, "0")}</span>
    ${cover}
    <span class="item-info">
      <button class="item-title" type="button" data-open-it="${index}" ${!score ? "disabled" : ""}>${escapeHtml(title)}${status ? `<span class="item-status">${status}</span>` : ""}</button>
      <span class="item-sub">${escapeHtml(sub)}</span>
      ${note}
    </span>
    <span class="item-actions">${open}${edits}</span>
  </div>`;
}

function openSetlist(id) {
  const sl = setlistState.items.find((item) => item.id === id);
  if (!sl) return;
  setlistState.currentId = id;
  setlistState.shared = null;
  renderSetlistDetail();
  el.setlistsView.scrollIntoView({ behavior: "smooth", block: "start" });
}

function touchSetlist(sl) {
  sl.updatedAt = new Date().toISOString();
}

function moveSetlistItem(index, delta) {
  const sl = currentSetlist();
  if (!sl || setlistState.shared) return;
  const target = index + delta;
  if (target < 0 || target >= sl.items.length) return;
  const [item] = sl.items.splice(index, 1);
  sl.items.splice(target, 0, item);
  touchSetlist(sl);
  saveSetlists();
  renderSetlistDetail();
}

function removeSetlistItem(index) {
  const sl = currentSetlist();
  if (!sl || setlistState.shared) return;
  const item = sl.items[index];
  if (!item) return;
  if (!confirm("从歌单移除这首？")) return;
  sl.items.splice(index, 1);
  touchSetlist(sl);
  saveSetlists();
  renderSetlistDetail();
}

function addScoreToSetlist(sl, scoreId, linkIndex = null) {
  if (!sl) return false;
  const score = state.items.find((item) => item.id === scoreId);
  if (!score) return false;
  const newItem = { kind: "score", scoreId, title: score.title, itemId: uid("i") };
  if (linkIndex !== null && sl.items[linkIndex]) {
    if (sl.items[linkIndex].composer) newItem.composer = sl.items[linkIndex].composer;
    if (sl.items[linkIndex].note) newItem.note = sl.items[linkIndex].note;
    sl.items[linkIndex] = newItem;
    touchSetlist(sl);
    saveSetlists();
    toast(`已挂上「${score.title}」`);
    return true;
  }
  if (sl.items.some((item) => item.kind === "score" && item.scoreId === scoreId)) {
    toast("这首已经在歌单里了");
    return false;
  }
  const scoreKeys = new Set([
    normalizeKey(score.title),
    normalizeKey(score.search?.titleSimp),
    normalizeKey(score.search?.titleTrad),
  ]);
  const pendingIndex = sl.items.findIndex((item) =>
    item.kind === "pending" && scoreKeys.has(normalizeKey(item.title))
  );
  if (pendingIndex >= 0) {
    if (sl.items[pendingIndex].composer) newItem.composer = sl.items[pendingIndex].composer;
    if (sl.items[pendingIndex].note) newItem.note = sl.items[pendingIndex].note;
    sl.items[pendingIndex] = newItem;
    toast(`已填上待补谱「${score.title}」`);
  } else {
    sl.items.push(newItem);
    toast(`已加入「${sl.name}」`);
  }
  touchSetlist(sl);
  saveSetlists();
  return true;
}

function addPendingToSetlist(sl, title, composer) {
  if (!sl) return;
  sl.items.push({ kind: "pending", title, composer, itemId: uid("i") });
  touchSetlist(sl);
  saveSetlists();
  toast(`已添加待补谱「${title}」`);
}

function showModal(modal) {
  modal.hidden = false;
  document.body.classList.add("modal-open");
}

function hideModal(modal) {
  modal.hidden = true;
  if (modal === el.setlistModal) setlistState.newSetlistScoreId = null;
  if (modal === el.songPicker) setlistState.linkIndex = null;
  const anyOpen = [...document.querySelectorAll(".modal")].some((item) => !item.hidden);
  if (!anyOpen) document.body.classList.remove("modal-open");
}

function hideAllModals() {
  document.querySelectorAll(".modal").forEach((modal) => { modal.hidden = true; });
  document.body.classList.remove("modal-open");
}

function openSetlistModal(scoreId = null) {
  setlistState.newSetlistScoreId = scoreId;
  el.setlistForm.reset();
  document.getElementById("setlist-modal-title").textContent = "新建歌单";
  showModal(el.setlistModal);
  setTimeout(() => el.setlistName.focus(), 20);
}

function createSetlist(name, date, venue) {
  const sl = {
    id: uid("sl"),
    name,
    date,
    venue,
    items: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  setlistState.items.push(sl);
  saveSetlists();
  return sl;
}

function openSongPicker(linkIndex = null) {
  const sl = currentSetlist();
  if (!sl || setlistState.shared) return;
  setlistState.linkIndex = linkIndex;
  setlistState.pickerTab = "library";
  el.pickerSearch.value = (linkIndex !== null && sl.items[linkIndex]?.title) ? sl.items[linkIndex].title : "";
  el.pendingForm.hidden = true;
  el.pendingForm.reset();
  el.pickerResults.hidden = false;
  el.pickerTabs.forEach((tab) => tab.classList.toggle("active", tab.dataset.pickerTab === "library"));
  renderPickerResults();
  showModal(el.songPicker);
  setTimeout(() => el.pickerSearch.focus(), 20);
}

function pickerMatches(query) {
  const tokens = tokenize(query);
  if (!tokens.length) {
    return state.items.slice().sort((a, b) => collator.compare(a.title, b.title)).slice(0, 40);
  }
  return state.items
    .map((item) => ({ item, score: scoreItem(item, tokens) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => (b.score - a.score) || collator.compare(a.item.title, b.item.title))
    .slice(0, 40)
    .map((entry) => entry.item);
}

function renderPickerResults() {
  if (setlistState.pickerTab !== "library") {
    el.pickerResults.hidden = true;
    el.pendingForm.hidden = false;
    return;
  }
  el.pickerResults.hidden = false;
  el.pendingForm.hidden = true;
  const sl = currentSetlist();
  const existing = new Set((sl?.items || []).filter((item) => item.kind === "score").map((item) => item.scoreId));
  const matches = pickerMatches(el.pickerSearch.value.trim());
  if (!matches.length) {
    el.pickerResults.innerHTML = `<div class="picker-empty">没搜到，换个关键词试试。</div>`;
    return;
  }
  el.pickerResults.innerHTML = matches.map((item) => {
    const added = existing.has(item.id);
    return `<div class="picker-item">
      <span class="item-cover"><img src="${escapeHtml(item.thumb)}" alt="" loading="lazy"></span>
      <span class="item-info">
        <span class="item-title">${escapeHtml(item.title)}</span>
        <span class="item-sub">${escapeHtml(item.composer || "未标注歌手")} · ${formatLabel(item)} ${totalPages(item)} 页</span>
      </span>
      <button class="mini-btn" type="button" data-picker-add="${escapeHtml(item.id)}" ${added && setlistState.linkIndex === null ? "disabled" : ""}>${added && setlistState.linkIndex === null ? "已在" : "加入"}</button>
    </div>`;
  }).join("");
}

function openAddToSetlist(scoreId) {
  if (!scoreId) return;
  setlistState.addScoreId = scoreId;
  const setlists = setlistState.items.slice().sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  el.addSetlistList.innerHTML = setlists.length
    ? setlists.map((sl) => `<button class="add-setlist-item" type="button" data-add-to-setlist="${escapeHtml(sl.id)}">
        <span><b>${escapeHtml(sl.name)}</b><span>${escapeHtml(sl.venue || "未填场地")} · ${sl.items.length} 首</span></span>
        <span>加入</span>
      </button>`).join("")
    : `<div class="add-setlist-empty">还没有歌单，先新建一个。</div>`;
  showModal(el.addSetlistModal);
}

function encodeSetlist(sl) {
  const payload = {
    v: 1,
    n: sl.name,
    d: sl.date || "",
    s: sl.venue || "",
    i: sl.items.map((item) => {
      const base = item.kind === "score"
        ? { k: "s", id: item.scoreId, c: item.composer || "", t: item.title || "" }
        : { k: "p", t: item.title, c: item.composer || "" };
      if (item.note) base.m = item.note;
      return base;
    }),
  };
  const base64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `${location.origin}${location.pathname}#set=${base64}`;
}

function decodeSetlist(hash) {
  const match = hash.match(/^#set=(.+)$/);
  if (!match) return null;
  try {
    const base64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(decodeURIComponent(escape(atob(padded))));
    if (!payload || !Array.isArray(payload.i)) return null;
    return {
      id: "shared",
      name: payload.n || "分享歌单",
      date: payload.d || "",
      venue: payload.s || "",
      items: payload.i.map((item) => item.k === "s"
        ? { kind: "score", scoreId: item.id, composer: item.c || "", title: item.t || "", note: item.m || "", itemId: uid("i") }
        : { kind: "pending", title: item.t || "", composer: item.c || "", note: item.m || "", itemId: uid("i") }),
      shared: true,
      updatedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.warn("分享链接解析失败", error);
    return null;
  }
}

async function shareSetlist(sl) {
  const url = encodeSetlist(sl);
  try {
    await navigator.clipboard.writeText(url);
    toast("分享链接已复制");
  } catch (error) {
    window.prompt("复制这个分享链接：", url);
  }
}

function toast(message) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { el.toast.hidden = true; }, 1800);
}

function seedSetlistIfNeeded() {
  if (setlistState.items.length || localStorage.getItem(SEEDED_KEY)) return;
  const items = SEED_SONGS.map(([composer, title]) => {
    const score = state.items.find((item) => normalizeKey(item.title) === normalizeKey(title));
    return score
      ? { kind: "score", scoreId: score.id, title, composer, itemId: uid("i") }
      : { kind: "pending", title, composer, itemId: uid("i") };
  });
  const sl = {
    id: uid("sl"),
    name: "演出歌单",
    date: "",
    venue: "",
    items,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  setlistState.items.push(sl);
  localStorage.setItem(SEEDED_KEY, "1");
  saveSetlists();
}

/* ---------- in-page upload ---------- */

const GH_OWNER = "zisonzishen0415-stack";
const GH_REPO = "beike-music";
const GH_BRANCH = "main";
const GH_TOKEN_KEY = "beike-gh-token";
const UPLOAD_EXTS = [".pdf", ".jpg", ".jpeg", ".png", ".webp", ".zip"];
const uploadState = { files: [], busy: false };

const getGhToken = () => localStorage.getItem(GH_TOKEN_KEY) || "";

function setUploadStatus(message, kind = "", html = false) {
  el.uploadStatus.className = `upload-status${kind ? ` ${kind}` : ""}`;
  if (html) el.uploadStatus.innerHTML = message;
  else el.uploadStatus.textContent = message;
}

function renderUploadView() {
  const token = getGhToken();
  el.uploadSetup.hidden = Boolean(token);
  el.uploadMain.hidden = !token;
  if (token) renderUploadList();
}

function openUploadModal() {
  showModal(el.uploadModal);
  renderUploadView();
  setUploadStatus("");
  el.uploadSetupStatus.textContent = "";
  el.uploadSetupStatus.className = "upload-status";
  setTimeout(() => {
    if (getGhToken()) el.uploadDrop.focus();
    else el.uploadToken.focus();
  }, 20);
}

function renderUploadList() {
  el.uploadList.hidden = !uploadState.files.length;
  if (!uploadState.files.length) {
    el.uploadList.innerHTML = "";
  } else {
    el.uploadList.innerHTML = uploadState.files.map((file, index) => {
      const name = file.webkitRelativePath || file.name;
      return `<div class="upload-file">
        <span class="name">${escapeHtml(name)}</span>
        <span class="size">${fmtBytes(file.size)}</span>
        <button type="button" data-upload-remove="${index}">移除</button>
      </div>`;
    }).join("");
  }
  el.uploadCommit.disabled = uploadState.busy || !uploadState.files.length;
}

function uploadPath(file) {
  const clean = (value) => value
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
  const raw = clean(file.webkitRelativePath || file.name);
  return ["uploads", raw].filter(Boolean).join("/");
}

function addUploadFiles(fileList) {
  const incoming = [...fileList];
  const existingKeys = new Set(uploadState.files.map((file) => `${uploadPath(file)}:${file.size}`));
  let added = 0;
  let dupes = 0;
  let unsupported = 0;
  for (const file of incoming) {
    const ext = `.${file.name.split(".").pop().toLowerCase()}`;
    if (!UPLOAD_EXTS.includes(ext)) {
      unsupported += 1;
      continue;
    }
    const key = `${uploadPath(file)}:${file.size}`;
    if (existingKeys.has(key)) {
      dupes += 1;
      continue;
    }
    existingKeys.add(key);
    uploadState.files.push(file);
    added += 1;
  }
  renderUploadList();
  const notes = [];
  if (unsupported) notes.push(`跳过 ${unsupported} 个不支持的文件`);
  if (dupes) notes.push(`忽略 ${dupes} 个重复文件`);
  setUploadStatus(notes.length ? `已添加 ${added} 个（${notes.join("，")}）` : `已选择 ${added} 个文件`);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
    reader.readAsDataURL(file);
  });
}

async function ghFetch(path, options = {}, token = getGhToken()) {
  const response = await fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}${path}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { message: text }; }
  }
  if (!response.ok) {
    const error = new Error(data?.message || `GitHub API ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function saveUploadToken() {
  const token = el.uploadToken.value.trim();
  if (!token) {
    el.uploadSetupStatus.textContent = "先粘贴 token";
    el.uploadSetupStatus.className = "upload-status error";
    return;
  }
  el.uploadSaveToken.disabled = true;
  el.uploadSetupStatus.textContent = "验证中…";
  el.uploadSetupStatus.className = "upload-status";
  try {
    await ghFetch("", {}, token);
    localStorage.setItem(GH_TOKEN_KEY, token);
    el.uploadToken.value = "";
    el.uploadSetupStatus.textContent = "";
    renderUploadView();
    el.uploadDrop.focus();
  } catch (error) {
    el.uploadSetupStatus.textContent = error.status === 401
      ? "token 无效或已过期"
      : `验证失败：${error.message}（确认 token 限定了 beike-music，且有 Contents 读写权限）`;
    el.uploadSetupStatus.className = "upload-status error";
  } finally {
    el.uploadSaveToken.disabled = false;
  }
}

async function uploadNow() {
  if (uploadState.busy) return;
  const files = [...uploadState.files];
  if (!files.length) return;
  if (!getGhToken()) {
    renderUploadView();
    return;
  }
  const tooBig = files.find((file) => file.size > 100 * 1024 * 1024);
  if (tooBig) {
    setUploadStatus(`文件超过 100MB：${tooBig.name}`, "error");
    return;
  }

  uploadState.busy = true;
  el.uploadCommit.disabled = true;
  el.uploadCommit.textContent = "上传中…";
  setUploadStatus("正在读取仓库…");

  try {
    const entries = new Map();
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      setUploadStatus(`上传文件 ${index + 1}/${files.length}：${file.name}`);
      const base64 = await fileToBase64(file);
      const blob = await ghFetch("/git/blobs", {
        method: "POST",
        body: JSON.stringify({ content: base64, encoding: "base64" }),
      });
      const path = uploadPath(file);
      entries.set(path, { path, mode: "100644", type: "blob", sha: blob.sha });
    }

    setUploadStatus("提交到 GitHub…");
    let committed = false;
    for (let attempt = 0; attempt < 2 && !committed; attempt += 1) {
      const ref = await ghFetch(`/git/ref/heads/${GH_BRANCH}`);
      const head = ref.object.sha;
      const parent = await ghFetch(`/git/commits/${head}`);
      const tree = await ghFetch("/git/trees", {
        method: "POST",
        body: JSON.stringify({ base_tree: parent.tree.sha, tree: [...entries.values()] }),
      });
      const commit = await ghFetch("/git/commits", {
        method: "POST",
        body: JSON.stringify({
          message: `Upload ${files.length} sheet music file(s)`,
          tree: tree.sha,
          parents: [head],
        }),
      });
      try {
        await ghFetch(`/git/refs/heads/${GH_BRANCH}`, {
          method: "PATCH",
          body: JSON.stringify({ sha: commit.sha, force: false }),
        });
        committed = true;
      } catch (error) {
        if (attempt === 1) throw error;
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }

    uploadState.files = [];
    renderUploadList();
    setUploadStatus(
      `已提交 ${files.length} 个文件，一两分钟后自动上线。<a href="https://github.com/${GH_OWNER}/${GH_REPO}/actions/workflows/ingest.yml" target="_blank" rel="noopener">查看进度</a>`,
      "ok",
      true,
    );
    toast("已提交，稍等片刻");
  } catch (error) {
    setUploadStatus(
      `上传失败：${error.message}${error.status === 401 || error.status === 403 ? "（看看 token 有没有 Contents 读写权限）" : ""}`,
      "error",
    );
  } finally {
    uploadState.busy = false;
    el.uploadCommit.textContent = "开始上传";
    renderUploadList();
  }
}

/* ---------- events ---------- */

let searchTimer = 0;

function bindEvents() {
  el.viewTabs.forEach((tab) => {
    tab.addEventListener("click", () => setAppView(tab.dataset.appView));
  });

  el.newSetlist.addEventListener("click", () => openSetlistModal());

  el.setlistForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = el.setlistName.value.trim();
    if (!name) return;
    const sl = createSetlist(name, el.setlistDate.value, el.setlistVenue.value.trim());
    const scoreId = setlistState.newSetlistScoreId;
    setlistState.newSetlistScoreId = null;
    hideModal(el.setlistModal);
    if (scoreId) {
      addScoreToSetlist(sl, scoreId);
    } else {
      setAppView("setlists");
      openSetlist(sl.id);
    }
    toast(`歌单「${name}」已创建`);
  });

  document.querySelectorAll("[data-modal-close]").forEach((button) => {
    button.addEventListener("click", () => {
      const modal = button.closest(".modal");
      if (modal) hideModal(modal);
    });
  });

  document.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-upload-open]");
    if (!trigger) return;
    event.preventDefault();
    openUploadModal();
  });

  el.uploadSetup.addEventListener("submit", (event) => {
    event.preventDefault();
    saveUploadToken();
  });
  el.uploadDrop.addEventListener("click", (event) => {
    if (event.target === el.uploadFiles) return;
    el.uploadFiles.click();
  });
  el.uploadDrop.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    el.uploadFiles.click();
  });
  el.uploadFiles.addEventListener("change", () => {
    if (el.uploadFiles.files) addUploadFiles(el.uploadFiles.files);
    el.uploadFiles.value = "";
  });
  ["dragenter", "dragover"].forEach((type) => {
    el.uploadDrop.addEventListener(type, (event) => {
      event.preventDefault();
      el.uploadDrop.classList.add("is-dragging");
    });
  });
  ["dragleave", "drop"].forEach((type) => {
    el.uploadDrop.addEventListener(type, (event) => {
      event.preventDefault();
      el.uploadDrop.classList.remove("is-dragging");
    });
  });
  el.uploadDrop.addEventListener("drop", (event) => {
    if (event.dataTransfer?.files?.length) addUploadFiles(event.dataTransfer.files);
  });
  el.uploadList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-upload-remove]");
    if (!button) return;
    uploadState.files.splice(Number(button.dataset.uploadRemove), 1);
    renderUploadList();
  });
  el.uploadCommit.addEventListener("click", uploadNow);
  el.uploadForget.addEventListener("click", () => {
    localStorage.removeItem(GH_TOKEN_KEY);
    uploadState.files = [];
    renderUploadView();
    setUploadStatus("");
    el.uploadSetupStatus.textContent = "";
    el.uploadSetupStatus.className = "upload-status";
    el.uploadToken.focus();
  });

  let pickerTimer = 0;
  el.pickerSearch.addEventListener("input", () => {
    window.clearTimeout(pickerTimer);
    pickerTimer = window.setTimeout(renderPickerResults, 70);
  });
  el.pickerTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      setlistState.pickerTab = tab.dataset.pickerTab;
      el.pickerTabs.forEach((candidate) => candidate.classList.toggle("active", candidate === tab));
      renderPickerResults();
      if (setlistState.pickerTab === "pending") {
        window.setTimeout(() => el.pendingTitle.focus(), 20);
      }
    });
  });

  el.pickerResults.addEventListener("click", (event) => {
    const button = event.target.closest("[data-picker-add]");
    if (!button) return;
    const sl = currentSetlist();
    if (!sl) return;
    const hadLink = setlistState.linkIndex !== null;
    const added = addScoreToSetlist(sl, button.dataset.pickerAdd, setlistState.linkIndex);
    if (added) setlistState.linkIndex = null;
    if (added && hadLink) {
      hideModal(el.songPicker);
      renderSetlistDetail();
      return;
    }
    renderPickerResults();
    renderSetlistDetail();
  });

  el.pendingForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = el.pendingTitle.value.trim();
    if (!title) return;
    const sl = currentSetlist();
    if (!sl) return;
    addPendingToSetlist(sl, title, el.pendingComposer.value.trim());
    el.pendingForm.reset();
    hideModal(el.songPicker);
    renderSetlistDetail();
  });

  el.addSetlistList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-add-to-setlist]");
    if (!button) return;
    const sl = setlistState.items.find((item) => item.id === button.dataset.addToSetlist);
    if (!sl || !setlistState.addScoreId) return;
    const added = addScoreToSetlist(sl, setlistState.addScoreId);
    if (added) hideModal(el.addSetlistModal);
    renderSetlistDetail();
  });

  el.addSetlistNew.addEventListener("click", () => {
    const scoreId = setlistState.addScoreId;
    hideModal(el.addSetlistModal);
    openSetlistModal(scoreId);
  });

  el.viewerAddSetlist.addEventListener("click", () => {
    if (current) openAddToSetlist(current.id);
  });

  el.setlistsList.addEventListener("click", (event) => {
    const emptyNew = event.target.closest("[data-empty-new]");
    if (emptyNew) { openSetlistModal(); return; }
    const open = event.target.closest("[data-open-setlist]");
    if (open) { openSetlist(open.dataset.openSetlist); return; }
    const share = event.target.closest("[data-share-setlist]");
    if (share) {
      const sl = setlistState.items.find((item) => item.id === share.dataset.shareSetlist);
      if (sl) shareSetlist(sl);
      return;
    }
    const del = event.target.closest("[data-delete-setlist]");
    if (del) {
      const sl = setlistState.items.find((item) => item.id === del.dataset.deleteSetlist);
      if (!sl) return;
      if (!confirm(`删除歌单「${sl.name}」？`)) return;
      setlistState.items = setlistState.items.filter((item) => item.id !== sl.id);
      saveSetlists();
      renderSetlistIndex();
      toast("歌单已删除");
    }
  });

  el.setlistDetail.addEventListener("click", (event) => {
    const back = event.target.closest("[data-back-setlists]");
    if (back) {
      setlistState.currentId = null;
      setlistState.shared = null;
      renderSetlistIndex();
      return;
    }
    const add = event.target.closest("[data-add-song]");
    if (add) { openSongPicker(); return; }
    const print = event.target.closest("[data-print-setlist]");
    if (print) { window.print(); return; }
    const share = event.target.closest("[data-share-current]");
    if (share) {
      const sl = currentSetlist();
      if (sl) shareSetlist(sl);
      return;
    }
    const del = event.target.closest("[data-delete-current]");
    if (del) {
      const sl = currentSetlist();
      if (!sl || setlistState.shared) return;
      if (!confirm(`删除歌单「${sl.name}」？`)) return;
      setlistState.items = setlistState.items.filter((item) => item.id !== sl.id);
      saveSetlists();
      setlistState.currentId = null;
      renderSetlistIndex();
      toast("歌单已删除");
      return;
    }
    const importShared = event.target.closest("[data-import-shared]");
    if (importShared) {
      const shared = setlistState.shared;
      if (!shared) return;
      const sl = {
        id: uid("sl"),
        name: shared.name,
        date: shared.date,
        venue: shared.venue,
        items: shared.items.map((item) => ({ ...item, itemId: uid("i") })),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setlistState.items.push(sl);
      saveSetlists();
      setlistState.shared = null;
      setlistState.currentId = sl.id;
      renderSetlistDetail();
      toast("已导入到我的歌单");
      return;
    }
    const playSetlist = event.target.closest("[data-play-setlist]");
    if (playSetlist) {
      const sl = currentSetlist();
      const built = buildViewerSetlist(sl);
      if (built) {
        viewerSetlist = built;
        openViewer(built.items[built.pos].scoreId, 1, playSetlist, true);
      }
      return;
    }
    const openScore = event.target.closest("[data-open-score]");
    if (openScore) {
      const sl = currentSetlist();
      viewerSetlist = buildViewerSetlist(sl, openScore.dataset.openScore);
      openViewer(openScore.dataset.openScore, 1, openScore, Boolean(viewerSetlist));
      return;
    }
    const openIt = event.target.closest("[data-open-it]");
    if (openIt) {
      const sl = currentSetlist();
      const item = sl && sl.items[Number(openIt.dataset.openIt)];
      if (item && item.kind === "score") {
        viewerSetlist = buildViewerSetlist(sl, item.scoreId);
        openViewer(item.scoreId, 1, openIt, Boolean(viewerSetlist));
      }
      return;
    }
    const editNote = event.target.closest("[data-item-note]");
    if (editNote) {
      const sl = currentSetlist();
      const index = Number(editNote.dataset.itemNote);
      const item = sl && sl.items[index];
      if (!sl || !item || setlistState.shared) return;
      const next = window.prompt("演出备注（例如：变调夹3品 / 降半音 / 76 BPM，留空清除）：", item.note || "");
      if (next === null) return;
      item.note = next.trim();
      touchSetlist(sl);
      saveSetlists();
      renderSetlistDetail();
      return;
    }
    const up = event.target.closest("[data-item-up]");
    if (up) { moveSetlistItem(Number(up.dataset.itemUp), -1); return; }
    const down = event.target.closest("[data-item-down]");
    if (down) { moveSetlistItem(Number(down.dataset.itemDown), 1); return; }
    const link = event.target.closest("[data-item-link]");
    if (link) { openSongPicker(Number(link.dataset.itemLink)); return; }
    const remove = event.target.closest("[data-item-remove]");
    if (remove) { removeSetlistItem(Number(remove.dataset.itemRemove)); }
  });

  el.setlistDetail.addEventListener("change", (event) => {
    const field = event.target.dataset.detailField;
    if (!field) return;
    const sl = currentSetlist();
    if (!sl || setlistState.shared) return;
    if (field === "name") {
      sl.name = event.target.value.trim() || "未命名歌单";
      event.target.value = sl.name;
    } else {
      sl[field] = event.target.value.trim();
    }
    touchSetlist(sl);
    saveSetlists();
  });

  el.search.addEventListener("input", () => {
    el.clearSearch.hidden = !el.search.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.query = el.search.value.trim();
      applyFilters();
    }, 70);
  });

  el.clearSearch.addEventListener("click", () => {
    el.search.value = "";
    state.query = "";
    el.clearSearch.hidden = true;
    applyFilters();
    el.search.focus();
  });

  el.searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    window.clearTimeout(searchTimer);
    state.query = el.search.value.trim();
    el.clearSearch.hidden = !state.query;
    applyFilters();
    if (matchMedia("(max-width: 760px)").matches) {
      el.search.blur();
      document.querySelector(".archive")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  el.sort.addEventListener("change", () => {
    state.sort = el.sort.value;
    applyFilters();
  });

  el.viewToggle.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button) return;
    state.view = button.dataset.view;
    localStorage.setItem("puji-view", state.view);
    setViewButtons();
    updateUrlState();
    renderResults();
  });

  if (el.instFilter) {
    el.instFilter.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-inst]");
      if (!button) return;
      state.instrument = button.dataset.inst;
      setInstButtons();
      applyFilters();
    });
  }

  el.results.addEventListener("click", (event) => {
    const card = event.target.closest(".work-card[data-id]");
    if (card) {
      openViewer(card.dataset.id, 1, card);
      return;
    }
    const action = event.target.closest("[data-action='clear']");
    if (action) {
      el.search.value = "";
      state.query = "";
      state.sort = "relevance";
      state.instrument = "all";
      el.sort.value = "relevance";
      el.clearSearch.hidden = true;
      setInstButtons();
      applyFilters();
      el.search.focus();
    }
  });

  el.viewer.addEventListener("click", (event) => {
    if (event.target.closest("[data-close]")) closeViewer();
  });

  el.infoToggle.addEventListener("click", () => {
    const shown = el.viewerShell.classList.toggle("show-info");
    el.infoToggle.setAttribute("aria-expanded", String(shown));
    window.setTimeout(relayoutViewer, 120);
  });

  el.prevPage.addEventListener("click", () => goPage(pageNum - 1));
  el.nextPage.addEventListener("click", () => goPage(pageNum + 1));
  el.pageInput.addEventListener("change", () => goPage(el.pageInput.value));
  el.zoomIn.addEventListener("click", () => setZoom(zoom + 0.2));
  el.zoomOut.addEventListener("click", () => setZoom(zoom - 0.2));
  el.zoomLabel.addEventListener("click", () => setZoom(1));
  el.zoomFit?.addEventListener("click", toggleFitWidth);
  el.viewerDownload.addEventListener("click", downloadCurrentScore);
  el.setlistPrev?.addEventListener("click", () => stepViewerSetlist(-1));
  el.setlistNext?.addEventListener("click", () => stepViewerSetlist(1));

  el.infoTags.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-tag]");
    if (!btn) return;
    const tag = btn.dataset.tag;
    closeViewer();
    setAppView("library");
    el.search.value = tag;
    state.query = tag;
    state.sort = "relevance";
    el.sort.value = "relevance";
    el.clearSearch.hidden = false;
    applyFilters();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  if (el.viewerFullscreen) {
    if (!document.fullscreenEnabled) {
      el.viewerFullscreen.hidden = true;
    } else {
      el.viewerFullscreen.addEventListener("click", () => {
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
        else el.viewerShell.requestFullscreen?.().catch(() => {});
      });
      document.addEventListener("fullscreenchange", () => {
        el.viewerFullscreen.textContent = document.fullscreenElement === el.viewerShell ? "退出全屏" : "全屏";
        window.setTimeout(relayoutViewer, 80);
      });
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !el.viewer.hidden) {
      acquireWakeLock();
    }
  });

  /* 触屏手势：单指左右滑翻页、双指缩放、双击放大/复位、轻点隐藏/显示工具栏 */
  let touchStart = null;
  let pinch = null;
  let lastTouchAt = 0;
  let lastTap = null;
  let tapTimer = 0;

  const twoTouchMid = (touches) => ({
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2,
    dist: Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY
    ),
  });

  const endPinch = (commit) => {
    if (!pinch) return;
    const p = pinch;
    pinch = null;
    p.node.style.transform = "";
    p.node.style.transformOrigin = "";
    const target = clamp(Math.round(p.startZoom * p.ratio * 100) / 100, ZOOM_MIN, ZOOM_MAX);
    if (commit && Math.abs(p.ratio - 1) > 0.02) {
      setZoom(target, captureAnchorAt(p.midX, p.midY));
    } else {
      el.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    }
  };

  const handleStageTap = (clientX, clientY) => {
    const now = Date.now();
    if (lastTap && now - lastTap.at < 320 && Math.hypot(clientX - lastTap.x, clientY - lastTap.y) < 40) {
      window.clearTimeout(tapTimer);
      lastTap = null;
      toggleZoomAt(clientX, clientY);
      return;
    }
    lastTap = { x: clientX, y: clientY, at: now };
    window.clearTimeout(tapTimer);
    tapTimer = window.setTimeout(() => {
      lastTap = null;
      // 信息抽屉开着时，轻点谱面先收起抽屉
      if (el.viewerShell.classList.contains("show-info")) {
        el.viewerShell.classList.remove("show-info");
        el.infoToggle.setAttribute("aria-expanded", "false");
        return;
      }
      setChromeHidden(!el.viewerShell.classList.contains("chrome-hidden"));
    }, 280);
  };

  el.stage.addEventListener("touchstart", (event) => {
    if (el.viewer.hidden) return;
    lastTouchAt = Date.now();
    if (event.touches.length >= 2) {
      const node = activeNode();
      if (!node || node.hidden) return;
      const rect = node.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const mid = twoTouchMid(event.touches);
      pinch = {
        startDist: Math.max(mid.dist, 10),
        startZoom: zoom,
        ratio: 1,
        midX: mid.x,
        midY: mid.y,
        node,
        originX: clamp((mid.x - rect.left) / rect.width, 0, 1),
        originY: clamp((mid.y - rect.top) / rect.height, 0, 1),
      };
      touchStart = null;
    } else if (event.touches.length === 1 && !pinch) {
      const t = event.touches[0];
      touchStart = { x: t.clientX, y: t.clientY, at: Date.now(), moved: false };
    }
  }, { passive: true });

  el.stage.addEventListener("touchmove", (event) => {
    lastTouchAt = Date.now();
    if (pinch && event.touches.length >= 2) {
      event.preventDefault();
      const mid = twoTouchMid(event.touches);
      const ratio = clamp(mid.dist / pinch.startDist, ZOOM_MIN / pinch.startZoom, ZOOM_MAX / pinch.startZoom);
      pinch.ratio = ratio;
      pinch.midX = mid.x;
      pinch.midY = mid.y;
      pinch.node.style.transformOrigin = `${pinch.originX * 100}% ${pinch.originY * 100}%`;
      pinch.node.style.transform = `scale(${ratio})`;
      el.zoomLabel.textContent = `${Math.round(pinch.startZoom * ratio * 100)}%`;
      return;
    }
    if (touchStart && event.touches.length === 1) {
      const t = event.touches[0];
      if (Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y) > 12) touchStart.moved = true;
    }
  }, { passive: false });

  el.stage.addEventListener("touchend", (event) => {
    lastTouchAt = Date.now();
    if (pinch) {
      if (event.touches.length < 2) endPinch(true);
      return;
    }
    if (event.touches.length > 0 || !touchStart) return;
    const t = event.changedTouches[0];
    const start = touchStart;
    touchStart = null;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const dt = Date.now() - start.at;
    if (!start.moved && dt < 350) {
      handleStageTap(t.clientX, t.clientY);
      return;
    }
    if (zoom <= 1.02 && dt < 900 &&
        Math.abs(dx) > Math.max(56, el.stage.clientWidth * 0.1) &&
        Math.abs(dx) > Math.abs(dy) * 1.4 && Math.abs(dy) < 80) {
      goPage(dx < 0 ? pageNum + 1 : pageNum - 1);
    }
  }, { passive: true });

  el.stage.addEventListener("touchcancel", () => {
    endPinch(false);
    touchStart = null;
  }, { passive: true });

  el.stage.addEventListener("dblclick", (event) => {
    if (Date.now() - lastTouchAt < 900) return;
    if (event.target.closest("button, a")) return;
    toggleZoomAt(event.clientX, event.clientY);
  });

  el.pageStrip.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-page]");
    if (button) goPage(Number(button.dataset.page));
  });

  el.viewerCopy.addEventListener("click", async () => {
    const original = el.viewerCopy.textContent;
    try {
      await navigator.clipboard.writeText(location.href);
      el.viewerCopy.textContent = "已复制";
    } catch {
      el.viewerCopy.textContent = "复制失败";
    }
    window.setTimeout(() => { el.viewerCopy.textContent = original; }, 1400);
  });

  document.addEventListener("keydown", (event) => {
    const tag = event.target.tagName;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(tag);

    const openModal = [...document.querySelectorAll(".modal")].find((modal) => !modal.hidden);
    if (openModal) {
      if (event.key === "Escape") {
        event.preventDefault();
        hideModal(openModal);
      }
      return;
    }

    if (event.key === "/" && !typing && el.viewer.hidden && setlistState.appView === "library") {
      event.preventDefault();
      el.search.focus();
      el.search.select();
      return;
    }

    if (event.key === "Escape") {
      if (!el.viewer.hidden) {
        event.preventDefault();
        closeViewer();
      } else if (state.query && setlistState.appView === "library") {
        event.preventDefault();
        el.search.value = "";
        state.query = "";
        el.clearSearch.hidden = true;
        applyFilters();
      }
      return;
    }

    if (el.viewer.hidden) return;

    if (!typing && event.key === "ArrowLeft") {
      event.preventDefault();
      goPage(pageNum - 1);
    } else if (!typing && event.key === "ArrowRight") {
      event.preventDefault();
      goPage(pageNum + 1);
    } else if (!typing && (event.key === " " || event.key === "PageDown" || event.key === "PageUp")) {
      event.preventDefault();
      const prev = event.key === "PageUp" || (event.key === " " && event.shiftKey);
      goPage(prev ? pageNum - 1 : pageNum + 1);
    } else if (!typing && (event.key === "+" || event.key === "=")) {
      event.preventDefault();
      setZoom(zoom + 0.2);
    } else if (!typing && event.key === "-") {
      event.preventDefault();
      setZoom(zoom - 0.2);
    } else if (!typing && event.key === "0") {
      event.preventDefault();
      setZoom(1);
    } else if (!typing && (event.key === "f" || event.key === "F")) {
      event.preventDefault();
      toggleFitWidth();
    } else if (!typing && event.key === "[" && viewerSetlist) {
      event.preventDefault();
      stepViewerSetlist(-1);
    } else if (!typing && event.key === "]" && viewerSetlist) {
      event.preventDefault();
      stepViewerSetlist(1);
    } else if (event.key === "Tab") {
      const focusables = [...el.viewer.querySelectorAll("a[href], button:not([disabled]), input, select, [tabindex]:not([tabindex='-1'])")]
        .filter((node) => node.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (el.viewer.hidden || !current) return;
      if (current.format === "pdf") {
        renderPdfPage(loadSeq).catch(showViewerError);
      } else if (el.image.naturalWidth) {
        layoutImage();
      }
    }, 160);
  });

  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    if (state.visible >= state.filtered.length) return;
    state.visible += PAGE_SIZE;
    renderResults();
  }, { rootMargin: "700px 0px" });
  observer.observe(el.sentinel);
}

function showFatalError(error) {
  el.results.setAttribute("aria-busy", "false");
  el.results.innerHTML = `<div class="state">
    <h2>曲谱库没加载出来</h2>
    <p>${escapeHtml(error?.message || String(error))}</p>
    <p>刷新一下试试。本地预览要先在项目目录运行 <code>python -m http.server 8000</code>，再打开 <code>http://localhost:8000</code>；直接双击 index.html 会被浏览器拦下。</p>
  </div>`;
  el.statCount.textContent = "—";
  console.error(error);
}

// 大曲库托管在 Cloudflare R2：索引和曲谱文件都在这个地址下，相对路径加前缀即可
const LIBRARY_BASE = "https://pub-ac6c486256464d70ad46f1c5518137f3.r2.dev";

async function loadLibrary() {
  if (!LIBRARY_BASE || LIBRARY_BASE.startsWith("__")) return [];
  try {
    const response = await fetch(`${LIBRARY_BASE}/library.json`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const abs = (path) => (path && !/^https?:/.test(path) ? `${LIBRARY_BASE}/${path}` : path);
    return (data.items || []).map((item) => ({
      ...item,
      files: (item.files || []).map(abs),
      thumb: abs(item.thumb),
    }));
  } catch (error) {
    console.error("大曲库加载失败", error);
    toast("曲谱库没加载上，先显示站内上传的谱");
    return [];
  }
}

async function init() {
  bindEvents();
  loadSetlists();
  readUrlState();

  try {
    const response = await fetch("data/scores.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const library = await loadLibrary();
    state.items = [...(data.items || []), ...library].map(prepareItem);
    state.defaultSorted = state.items.slice().sort((a, b) => collator.compare(a.title, b.title));

    applyFilters();

    const sharedHash = location.hash.startsWith("#set=");
    const shared = decodeSetlist(location.hash);
    if (shared) {
      setlistState.shared = shared;
      setAppView("setlists");
    } else {
      if (sharedHash) toast("分享链接无效");
      seedSetlistIfNeeded();
      setAppView("library");
    }

    const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
    const deepLink = hash.get("s");
    if (deepLink) {
      openViewer(decodeURIComponent(deepLink), Number(hash.get("p")) || 1);
    }
  } catch (error) {
    showFatalError(error);
  }
}

init();
