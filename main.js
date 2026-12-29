// Highlight to Note: mark PDF text with one key, save everything with another.
//
// Marking only draws on screen, so it is instant. Saving writes all waiting changes in one go:
// standard highlights into the PDF, quotes with a link back into notes. Waiting changes are kept
// in local storage until then.
//
// Plain JavaScript on purpose: there is no build step, this file is what Obsidian runs.
// Parts marked "not a public API" use Obsidian's built-in PDF viewer and may need care when
// Obsidian changes.
const { Notice, Plugin, PluginSettingTab, Setting, TFile, loadPdfJs, normalizePath } = require("obsidian");

// `heading: null` marks in the PDF only. A missing heading is added to the note above the next
// one in this list, so the order here is the order of sections in a note.
const DEFAULT_SETTINGS = {
  keys: [
    { key: "h", color: "#fff082", heading: null },
    { key: "d", color: "#96cdff", heading: "Definitions" },
    { key: "k", color: "#fff082", heading: "Key ideas" },
    { key: "g", color: "#aae8a0", heading: "Key ideas" },
    { key: "r", color: "#ffafaa", heading: "Key ideas" },
  ],
  saveKey: "s",
  removeKey: "h",
  backup: true,
};
const BACKUP_FOLDER = ".highlight-to-note/originals"; // hidden from Obsidian, survives an uninstall
const PENDING_KEY = "highlight-to-note-pending"; // PDF path -> { adds, removes } not saved yet
const LINK_MARGIN = 50; // space above a highlight that a link scrolls to, in pixels; the same as Obsidian's
const PATCH = 0.6; // how far a clean patch reaches past the highlight it hides, in PDF points

const hexToRgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

// ---- Reading a selection ----

// A selection that starts or ends inside a word takes the whole word.
const isLetter = (char) => /[\p{L}\p{N}]/u.test(char || "");
function wordStart(text, at) {
  if (isLetter(text[at])) while (isLetter(text[at - 1])) at--;
  return at;
}
function wordEnd(text, at) {
  if (isLetter(text[at - 1])) while (isLetter(text[at])) at++;
  return at;
}

// The selected lines on each page, with their boxes in PDF coordinates.
function readSelection(viewer, range) {
  const pages = [];
  for (const layer of viewer.container.querySelectorAll(".page .textLayer")) {
    if (!range.intersectsNode(layer)) continue;
    const page = Number(layer.closest(".page").dataset.pageNumber);
    const box = layer.getBoundingClientRect();
    const pieces = [];
    const walker = layer.ownerDocument.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node)) continue;
      const part = layer.ownerDocument.createRange();
      part.setStart(node, node === range.startContainer ? wordStart(node.data, range.startOffset) : 0);
      part.setEnd(node, node === range.endContainer ? wordEnd(node.data, range.endOffset) : node.length);
      const text = part.toString();
      if (!text) continue;
      const rect = part.getBoundingClientRect();
      // Fractions of the page as it is shown, so lines are found the same way on a rotated page.
      pieces.push({
        text,
        left: (rect.left - box.left) / box.width,
        right: (rect.right - box.left) / box.width,
        top: (rect.top - box.top) / box.height,
        bottom: (rect.bottom - box.top) / box.height,
      });
    }
    const lines = toLines(pieces, box.width / box.height);
    if (lines.length) pages.push({ page, lines });
  }
  return dropRunningLines(pages)
    .filter(({ lines }) => lines.length)
    .map(({ page, lines }) => {
      const { viewport } = viewer.getPageView(page - 1);
      return { page, lines: lines.map((line) => toPdfBox(line, viewport)) };
    });
}

function toPdfBox({ text, left, right, top, bottom }, viewport) {
  const [ax, ay] = viewport.convertToPdfPoint(left * viewport.width, bottom * viewport.height);
  const [bx, by] = viewport.convertToPdfPoint(right * viewport.width, top * viewport.height);
  return { text, x1: Math.min(ax, bx), y1: Math.min(ay, by), x2: Math.max(ax, bx), y2: Math.max(ay, by) };
}

// Joins text pieces that sit on one line. `aspect` is page width / height, to compare the
// horizontal gap with the height of the text.
function toLines(pieces, aspect = 1) {
  const lines = [];
  for (const piece of pieces) {
    const line = lines[lines.length - 1];
    if (!piece.text.trim()) {
      if (line) line.text += piece.text;
      continue;
    }
    const height = piece.bottom - piece.top;
    const overlap = line ? Math.min(line.bottom, piece.bottom) - Math.max(line.top, piece.top) : 0;
    const sameLine = line && overlap > 0.4 * Math.min(line.bottom - line.top, height);
    // A wide gap means another column.
    if (sameLine && (piece.left - line.right) * aspect < 2.5 * Math.max(line.bottom - line.top, height)) {
      line.text += piece.text;
      line.left = Math.min(line.left, piece.left);
      line.right = Math.max(line.right, piece.right);
      line.top = Math.min(line.top, piece.top);
      line.bottom = Math.max(line.bottom, piece.bottom);
    } else {
      lines.push({ ...piece });
    }
  }
  return lines;
}

// A selection across pages also catches the footer and header between them: lines at the very
// edge of the page, set apart from the text.
function dropRunningLines(pages) {
  const apart = (upper, lower, line) => lower.top - upper.bottom > 1.2 * (line.bottom - line.top);
  return pages.map(({ page, lines }, i) => {
    const kept = [...lines];
    while (i < pages.length - 1 && kept.length > 1) {
      const [before, last] = kept.slice(-2);
      if (last.top < 0.88 || !apart(before, last, last)) break;
      kept.pop();
    }
    while (i > 0 && kept.length > 1) {
      const [first, after] = kept;
      if (first.bottom > 0.12 || !apart(first, after, first)) break;
      kept.shift();
    }
    return { page, lines: kept };
  });
}

// ---- Quotes ----

// One paragraph from the printed lines: words split at a line end are rejoined, but common
// compounds such as "high-level" keep their hyphen.
function joinLines(lines) {
  const cjk = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
  return lines
    .map((line) => line.trim())
    .reduce((text, line) => {
      if (!text) return line;
      const split = text.match(/(\p{L}+)-$/u);
      if (split && /^\p{Ll}/u.test(line)) {
        const compound = /^(high|low|single|two|three|self|well|first|non)$/i.test(split[1]) && !/^(er|est|ly)\b/.test(line);
        return (compound ? text : text.slice(0, -1)) + line;
      }
      return cjk.test(text[text.length - 1]) && cjk.test(line[0]) ? text + line : `${text} ${line}`;
    }, "")
    .replace(/[\ufb00-\ufb06]/g, (ligature) => ligature.normalize("NFKC"))
    .replace(/\s+/g, " ")
    .trim();
}

const escapeMarkdown = (text) =>
  text
    .replace(/[\\`*_[\]<$~]/g, "\\$&")
    .replace(/%%|==/g, (pair) => `\\${pair[0]}\\${pair[1]}`)
    .replace(/^([#>+-])/, "\\$1")
    .replace(/^(\d+)([.)])/, "$1\\$2");

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

// Line indexes of the headings called `name`, ignoring fenced code.
function findHeading(lines, name) {
  let fence = false;
  return lines.findIndex((line) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    return !fence && line.match(HEADING)?.[2] === name;
  });
}

// Puts a quote at the end of the section `heading`. `order` lists all headings the plugin uses.
function addQuote(note, quote, heading, order = [heading]) {
  const lines = note.split("\n");
  let start = findHeading(lines, heading);
  if (start < 0) {
    const later = order.slice(order.indexOf(heading) + 1).map((name) => findHeading(lines, name));
    const before = later.find((at) => at >= 0) ?? -1;
    if (before >= 0) {
      lines.splice(before, 0, `## ${heading}`, "");
      start = before;
    } else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      if (lines.length) lines.push("");
      lines.push(`## ${heading}`);
      start = lines.length - 1;
    }
  }
  const level = lines[start].match(/^#+/)[0].length;
  let end = lines.length;
  for (let i = start + 1, fence = false; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    if (!fence && (lines[i].match(HEADING)?.[1].length ?? 9) <= level) {
      end = i;
      break;
    }
  }
  let last = end;
  while (last > start + 1 && !lines[last - 1].trim()) last--;
  lines.splice(last, end - last, "", quote, "");
  return lines.join("\n");
}

// Links to a highlight, as [[file.pdf#page=1&annotation=2R|text]] or [text](file.pdf#page=1&annotation=2R).
const WIKI_LINK = /\[\[([^\]|#\n]+)#page=(\d+)&annotation=(\w+)([^\]|\n]*)(?:\|[^\]\n]*)?\]\]/g;
const MD_LINK = /\[[^\]\n]*\]\(<?([^#\n<>]+?)#page=(\d+)&annotation=(\w+)([^)>\n]*)>?\)/g;

// Links from other tools may name their colour, or leave it out.
const NAMED_COLORS = { yellow: "255,240,130", blue: "150,205,255", green: "170,232,160", red: "255,175,170" };
function linkColor(params) {
  const color = params.match(/&color=([\w,]+)/)?.[1].toLowerCase();
  return /^\d+,\d+,\d+$/.test(color) ? color : NAMED_COLORS[color] || NAMED_COLORS.yellow;
}

// The highlight that the part of a link after the file name leads to.
function highlightLink(subpath) {
  const params = new URLSearchParams((subpath || "").replace(/^#/, ""));
  const page = Number(params.get("page"));
  const id = params.get("annotation");
  return page && id ? { page, id } : null;
}

function findLinks(text) {
  const found = [WIKI_LINK, MD_LINK].flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => {
      let path = match[1];
      if (pattern === MD_LINK) {
        try {
          path = decodeURI(path);
        } catch {
          // Not encoded: use it as it is.
        }
      }
      return { start: match.index, end: match.index + match[0].length, path, page: Number(match[2]), id: match[3], color: linkColor(match[4]) };
    })
  );
  return found.sort((a, b) => a.start - b.start);
}

// Takes a highlight's quote out of the note, however it was edited. Text that was rewritten
// outside a quote block is the reader's own: it stays, and only the dead link goes.
function removeQuote(note, isTarget) {
  const lines = note.split("\n");
  const at = lines.findIndex((line) => findLinks(line).some(isTarget));
  if (at < 0) return { text: note, kept: false };
  if (!lines[at].startsWith(">")) {
    for (const link of findLinks(lines[at]).filter(isTarget).reverse()) {
      let before = lines[at].slice(0, link.start);
      let after = lines[at].slice(link.end);
      if (before.endsWith("(") && after.startsWith(")")) {
        before = before.slice(0, -1).trimEnd();
        after = after.slice(1);
      } else if (before.endsWith(", ")) before = before.slice(0, -2);
      else if (after.startsWith(", ")) after = after.slice(2);
      lines[at] = before + after;
    }
    return { text: lines.join("\n"), kept: true };
  }
  // A quote split over several lines has its link on the last one.
  let first = at;
  while (first > 0 && lines[first - 1].startsWith(">") && !findLinks(lines[first - 1]).length) first--;
  const blankAfter = at + 1 < lines.length && !lines[at + 1].trim();
  lines.splice(first, at - first + (blankAfter ? 2 : 1));
  return { text: lines.join("\n"), kept: false };
}

// ---- Which note a page belongs to ----

// Accepts "book.pdf" and "[[book.pdf]]", also with the quote marks that YAML needs typed into the
// properties box, where they become part of the text.
const linkTarget = (value) => (typeof value === "string" && value.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/^\[\[|\]\]$/g, "").split(/[|#]/)[0].trim()) || null;

// The PDF that a Progress Roadmap block names for all its lessons.
function roadmapPdf(text) {
  const block = text.match(/^(```|~~~)roadmap[^\S\n]*\n([\s\S]*?)^\1/m);
  const line = block?.[2].match(/^pdf:(.*)$/m);
  return linkTarget(line?.[1].replace(/\s#.*$/, ""));
}

// `notes` are { path, first, last } for one PDF. A note runs until the next one starts, unless it
// says where it ends.
function noteForPage(notes, page) {
  const sorted = [...notes].sort((a, b) => a.first - b.first || a.path.localeCompare(b.path));
  const owner = sorted.filter((note) => note.first <= page).pop();
  if (!owner) return null;
  const found = sorted.find((note) => note.first === owner.first);
  return found.last && page > found.last ? null : found.path;
}

// ---- Highlights in the PDF ----

async function highlightsOn(doc, page) {
  const annotations = await (await doc.getPage(page)).getAnnotations();
  return annotations.filter((annotation) => annotation.subtype === "Highlight");
}

const hasPoint = (box, [x, y]) => x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2;

// A saved highlight's boxes, one per line of text.
function boxesOf({ quadPoints }) {
  const boxes = [];
  for (let i = 0; i + 7 < (quadPoints?.length ?? 0); i += 8) {
    const xs = [quadPoints[i], quadPoints[i + 2], quadPoints[i + 4], quadPoints[i + 6]];
    const ys = [quadPoints[i + 1], quadPoints[i + 3], quadPoints[i + 5], quadPoints[i + 7]];
    boxes.push({ x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) });
  }
  return boxes;
}

function highlightData(page, lines, rgb) {
  const xs = lines.flatMap((line) => [line.x1, line.x2]);
  const ys = lines.flatMap((line) => [line.y1, line.y2]);
  return {
    annotationType: 9, // pdf.js AnnotationEditorType.HIGHLIGHT
    color: rgb,
    opacity: 1,
    thickness: 12,
    quadPoints: new Float32Array(lines.flatMap(({ x1, y1, x2, y2 }) => [x1, y2, x2, y2, x1, y1, x2, y1])),
    outlines: lines.map(({ x1, y1, x2, y2 }) => [x1, y1, x1, y2, x2, y2, x2, y1]),
    pageIndex: page - 1,
    rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    rotation: 0,
    structTreeParentId: null,
  };
}

const readingOrder = (a, b) => a.pages[0].page - b.pages[0].page || b.pages[0].lines[0].y2 - a.pages[0].lines[0].y2;
const startsWith = (bytes, prefix) => bytes.length >= prefix.length && prefix.every((byte, i) => byte === bytes[i]);
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// `places` names the note each quote went to, one entry per quote.
function savedMessage({ saved, removed, places, kept }) {
  const parts = [];
  if (saved) {
    const perNote = new Map();
    for (const name of places) perNote.set(name, (perNote.get(name) || 0) + 1);
    const where = [...perNote].map(([name, n]) => [n, `in ${name}`]);
    if (saved > places.length) where.push([saved - places.length, "in the PDF only"]);
    const list = where.length === 1 ? ` ${where[0][1]}` : `: ${where.map(([n, place]) => `${n} ${place}`).join(", ")}`;
    parts.push(`${count(saved, "highlight")} saved${list}`);
  }
  if (removed) parts.push(`${removed} removed`);
  if (kept) parts.push("Text you rewrote stays in the note.");
  return parts.join(". ");
}

function waitingText({ adds, removes }) {
  return [adds && count(adds, "unsaved highlight"), removes && `${removes} to remove`].filter(Boolean).join(", ");
}

class Highlighter {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.pending = this.app.loadLocalStorage(PENDING_KEY) || {};
    this.saved = new Map(); // PDF path -> highlights saved since the pane loaded, so not on its canvas
    this.gone = new Map(); // PDF path -> ids deleted since the pane loaded, so still on its canvas
    this.watched = new Map(); // PDF viewer -> function that stops watching it
    this.saving = false;
  }

  // ---- State ----

  waiting(path) {
    return this.pending[path] || { adds: [], removes: [] };
  }

  setWaiting(path, waiting) {
    if (waiting.adds.length || waiting.removes.length) this.pending[path] = waiting;
    else delete this.pending[path];
    this.app.saveLocalStorage(PENDING_KEY, this.pending);
    this.plugin.showWaiting();
    this.redraw(path);
  }

  counts() {
    const all = Object.values(this.pending);
    const sum = (number) => all.reduce((total, waiting) => total + number(waiting), 0);
    return { adds: sum(({ adds }) => adds.length), removes: sum(({ removes }) => new Set(removes.map((r) => r.group)).size) };
  }

  count() {
    const { adds, removes } = this.counts();
    return adds + removes;
  }

  // Highlights that are still in the loaded PDF but count as removed.
  hiddenIds(path) {
    return new Set([...this.waiting(path).removes.map((entry) => entry.id), ...(this.gone.get(path) || [])]);
  }

  // Changed by something else: what we remember about this file no longer holds.
  onModify(file) {
    if (this.ownWrite?.path === file.path && this.ownWrite.mtime === file.stat.mtime) return;
    this.saved.delete(file.path);
    this.gone.delete(file.path);
    const { adds, removes } = this.waiting(file.path);
    if (removes.length) this.setWaiting(file.path, { adds, removes: [] });
  }

  onRename(file, oldPath) {
    for (const map of [this.saved, this.gone]) {
      if (map.has(oldPath)) map.set(file.path, map.get(oldPath));
      map.delete(oldPath);
    }
    if (!this.pending[oldPath]) return;
    const waiting = this.pending[oldPath];
    delete this.pending[oldPath];
    this.setWaiting(file.path, waiting);
  }

  onDelete(file) {
    this.saved.delete(file.path);
    this.gone.delete(file.path);
    if (this.pending[file.path]) this.setWaiting(file.path, { adds: [], removes: [] });
  }

  // ---- Panes ----

  // Every open PDF pane that has loaded. Not a public API.
  panes() {
    return this.app.workspace.getLeavesOfType("pdf").flatMap(({ view }) => {
      const child = view?.viewer?.child;
      const outer = child?.pdfViewer;
      return outer?.pdfViewer && outer.eventBus && view.file ? [{ view, child, file: view.file, viewer: outer.pdfViewer, bus: outer.eventBus }] : [];
    });
  }

  // Pages are drawn again on scroll and zoom, so the marks are put back each time.
  watch() {
    const panes = this.panes();
    for (const [viewer, stop] of this.watched) {
      if (panes.some((pane) => pane.viewer === viewer)) continue;
      stop();
      this.watched.delete(viewer);
    }
    for (const { view, child, viewer, bus } of panes) {
      if (this.watched.has(viewer)) continue;
      const onRendered = ({ pageNumber }) => view.file && this.drawPage(view.file.path, viewer, pageNumber);
      const events = ["pagerendered", "annotationlayerrendered"];
      for (const event of events) bus.on(event, onRendered);
      const restore = [this.ignoreRemoved(view, child), this.followLinks(view, child, viewer)];
      this.watched.set(viewer, () => {
        events.forEach((event) => bus.off(event, onRendered));
        restore.forEach((undo) => undo());
      });
      this.redraw(view.file.path);
    }
  }

  // Until the pane reloads, Obsidian still finds a removed highlight at its old place and opens a
  // popup when it is clicked. Make its lookup skip those.
  ignoreRemoved(view, child) {
    if (typeof child.getAnnotationFromEvt !== "function") return () => {};
    child.getAnnotationFromEvt = (...args) => {
      const found = Object.getPrototypeOf(child).getAnnotationFromEvt.apply(child, args);
      return found && this.hiddenIds(view.file?.path).has(found.data?.id) ? null : found;
    };
    return () => delete child.getAnnotationFromEvt;
  }

  // In a PDF that is already open, Obsidian follows a link to the page but not to the highlight,
  // which can stay out of view. Go the rest of the way.
  followLinks(view, child, viewer) {
    if (typeof child.applySubpath !== "function") return () => {};
    child.applySubpath = (subpath) => {
      Object.getPrototypeOf(child).applySubpath.call(child, subpath);
      const link = highlightLink(subpath);
      this.wanted = link; // a newer link wins
      if (link && viewer.pdfDocument) {
        this.scrollTo(view, viewer, link).catch((error) => console.error("Highlight to Note: could not scroll to the highlight", error));
      }
    };
    return () => delete child.applySubpath;
  }

  async scrollTo(view, viewer, link) {
    if (link.page > viewer.pagesCount) return;
    await viewer.pagesPromise;
    const pdfPage = await viewer.pdfDocument.getPage(link.page);
    const inPdf = (await pdfPage.getAnnotations()).find((annotation) => annotation.id === link.id);
    const saved = this.saved.get(view.file?.path)?.find((entry) => entry.id === link.id && entry.page === link.page);
    const boxes = saved?.lines || (inPdf ? boxesOf(inPdf) : []);
    await sleep(0); // after Obsidian's own jump to the page
    if (this.wanted !== link || !boxes.length) return;
    const { div, viewport } = viewer.getPageView(link.page - 1);
    const corners = boxes.flatMap((box) => [viewport.convertToViewportPoint(box.x1, box.y1), viewport.convertToViewportPoint(box.x2, box.y2)]);
    const [left, top] = [0, 1].map((axis) => Math.min(...corners.map((corner) => corner[axis])));
    const pane = viewer.container.getBoundingClientRect();
    const page = div.getBoundingClientRect();
    viewer.container.scrollBy(page.left + div.clientLeft + left - pane.left - LINK_MARGIN, page.top + div.clientTop + top - pane.top - LINK_MARGIN);
  }

  // When the plugin starts or stops, an open pane may be older than its file, since our own saves
  // skip the reload. Load just those panes again, once, so nothing saved is missing from view.
  async refreshStale() {
    for (const { view, file, viewer } of this.panes()) {
      const loaded = await viewer.pdfDocument?.getDownloadInfo();
      if (loaded && view.file === file && loaded.length !== file.stat.size) await view.onLoadFile(file);
    }
  }

  stop() {
    for (const [viewer, stop] of this.watched) {
      stop();
      viewer.container?.querySelectorAll(".htn-layer").forEach((layer) => layer.remove());
    }
    this.watched.clear();
    this.refreshStale().catch((error) => console.error("Highlight to Note: refresh failed", error));
  }

  // ---- Drawing ----

  redraw(path) {
    for (const { file, viewer } of this.panes()) {
      if (file.path !== path) continue;
      for (const element of viewer.container.querySelectorAll(".page[data-page-number]")) {
        if (element.querySelector("canvas")) this.drawPage(path, viewer, Number(element.dataset.pageNumber));
      }
    }
  }

  async drawPage(path, viewer, page) {
    const view = viewer.getPageView(page - 1);
    if (!view?.div || !view.pdfPage) return;
    const turn = (view.htnTurn = (view.htnTurn || 0) + 1); // a newer draw of this page wins
    const painted = (await view.pdfPage.getAnnotations()).filter((annotation) => annotation.subtype === "Highlight");
    if (view.htnTurn !== turn) return;

    const hidden = this.hiddenIds(path);
    // No hover effects on a removed highlight.
    for (const element of view.div.querySelectorAll(".highlightAnnotation[data-annotation-id]")) {
      element.style.visibility = hidden.has(element.dataset.annotationId) ? "hidden" : "";
    }
    const onCanvas = new Set(painted.map((highlight) => highlight.id));
    const marks = this.waiting(path).adds.flatMap((add) =>
      add.pages.filter((entry) => entry.page === page).flatMap((entry) => entry.lines.map((line) => ({ ...line, rgb: add.rgb })))
    );
    for (const entry of this.saved.get(path) || []) {
      if (entry.page === page && !hidden.has(entry.id) && !onCanvas.has(entry.id)) marks.push(...entry.lines.map((line) => ({ ...line, rgb: entry.rgb })));
    }
    const covers = painted.filter((highlight) => hidden.has(highlight.id)).flatMap(boxesOf);

    // A patch may also wipe part of a neighbour that stays, so that part is drawn again.
    for (const highlight of covers.length ? painted : []) {
      if (hidden.has(highlight.id)) continue;
      for (const box of boxesOf(highlight)) {
        for (const cover of covers) {
          const both = {
            x1: Math.max(box.x1, cover.x1 - PATCH),
            y1: Math.max(box.y1, cover.y1 - PATCH),
            x2: Math.min(box.x2, cover.x2 + PATCH),
            y2: Math.min(box.y2, cover.y2 + PATCH),
          };
          if (both.x1 < both.x2 && both.y1 < both.y2) marks.push({ ...both, rgb: [...(highlight.color || [255, 240, 130])] });
        }
      }
    }

    const layers = [];
    if (covers.length) layers.push(await this.coverLayer(view, covers));
    if (view.htnTurn !== turn) return;
    if (marks.length) {
      const layer = createDiv("htn-layer htn-marks");
      for (const line of marks) {
        const mark = layer.createDiv();
        mark.style.background = `rgb(${line.rgb.join(", ")})`;
        this.place(mark, view.viewport, line);
      }
      layers.push(layer);
    }
    view.div.querySelectorAll(":scope > .htn-layer").forEach((layer) => layer.remove());
    view.div.querySelector(":scope > .canvasWrapper")?.after(...layers);
  }

  // Percentages, so marks stay in place while the page is zoomed.
  place(element, viewport, box) {
    const [ax, ay] = viewport.convertToViewportPoint(box.x1, box.y1);
    const [bx, by] = viewport.convertToViewportPoint(box.x2, box.y2);
    element.style.left = `${(Math.min(ax, bx) / viewport.width) * 100}%`;
    element.style.top = `${(Math.min(ay, by) / viewport.height) * 100}%`;
    element.style.width = `${(Math.abs(bx - ax) / viewport.width) * 100}%`;
    element.style.height = `${(Math.abs(by - ay) / viewport.height) * 100}%`;
  }

  // A removed highlight is still painted on the page, so clean pieces of the page go over it. The
  // layer has exactly the page canvas's pixels, or the text in the patches would look shifted.
  async coverLayer({ div, pdfPage, viewport, outputScale, pageColors, pageBackground, pageInvert }, boxes) {
    const page = div.querySelector(":scope > .canvasWrapper canvas");
    const sx = outputScale?.sx ?? page.width / viewport.width;
    const sy = outputScale?.sy ?? page.height / viewport.height;
    const clean = createEl("canvas");
    clean.width = page.width;
    clean.height = page.height;
    // background and invert are Obsidian's own additions to pdf.js, for "Adapt to theme".
    const look = { pageColors, background: pageBackground, invert: pageInvert };
    const transform = sx === 1 && sy === 1 ? null : [sx, 0, 0, sy, 0, 0];
    await pdfPage.render({ canvasContext: clean.getContext("2d", { alpha: false }), transform, viewport, annotationMode: 0, ...look }).promise;
    const layer = createDiv("htn-layer");
    const patches = layer.createEl("canvas");
    patches.width = page.width;
    patches.height = page.height;
    const context = patches.getContext("2d");
    for (const box of boxes) {
      const [ax, ay] = viewport.convertToViewportPoint(box.x1 - PATCH, box.y1 - PATCH);
      const [bx, by] = viewport.convertToViewportPoint(box.x2 + PATCH, box.y2 + PATCH);
      const left = Math.floor(Math.min(ax, bx) * sx);
      const top = Math.floor(Math.min(ay, by) * sy);
      const width = Math.ceil(Math.max(ax, bx) * sx) - left;
      const height = Math.ceil(Math.max(ay, by) * sy) - top;
      context.drawImage(clean, left, top, width, height, left, top, width, height);
    }
    return layer;
  }

  // ---- Marking ----

  // The PDF pane holding the current selection, or null.
  target(doc) {
    const selection = doc.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const pane = this.panes().find(({ viewer }) => viewer.container.contains(range.commonAncestorContainer));
    return pane ? { ...pane, range } : null;
  }

  // Marks the selection with one of the settings' key rows. Returns whether there was one.
  mark(doc, { color, heading }) {
    this.watch();
    const target = this.target(doc);
    if (!target) return false;
    let pages;
    try {
      pages = readSelection(target.viewer, target.range);
    } catch (error) {
      console.error("Highlight to Note: reading the selection failed", error);
      new Notice(`Could not read the selection: ${error.message}`);
      return true;
    }
    if (!pages.length) return false;
    doc.getSelection().removeAllRanges();
    const { path } = target.file;
    const add = { key: `${Date.now()}-${Math.random()}`, rgb: hexToRgb(color), heading, pages };
    const { adds, removes } = this.waiting(path);
    this.setWaiting(path, { adds: [...adds, add], removes });
    this.refuseProtected(path, target.viewer.pdfDocument, add);
    return true;
  }

  // Drawing is instant, so a PDF that must not be changed is found out just after.
  async refuseProtected(path, doc, add) {
    const reason = await protection(doc);
    if (!reason) return;
    const { adds, removes } = this.waiting(path);
    this.setWaiting(path, { adds: adds.filter((entry) => entry.key !== add.key), removes });
    new Notice(`Cannot highlight here: ${reason}`);
  }

  // Acts on the highlight under the mouse: `row` null unmarks it, otherwise it becomes that kind.
  change(doc, row) {
    const mouse = this.plugin.mouse;
    if (mouse?.doc !== doc) return false;
    const element = doc.elementFromPoint(mouse.x, mouse.y)?.closest(".page[data-page-number]");
    const pane = element && this.panes().find(({ viewer }) => viewer.container.contains(element));
    const text = element?.querySelector(".textLayer");
    if (!pane || !text) return false;
    const page = Number(element.dataset.pageNumber);
    const view = pane.viewer.getPageView(page - 1);
    const box = text.getBoundingClientRect();
    const point = view.viewport.convertToPdfPoint(
      ((mouse.x - box.left) * view.viewport.width) / box.width,
      ((mouse.y - box.top) * view.viewport.height) / box.height
    );
    const { path } = pane.file;
    const { adds, removes } = this.waiting(path);
    const isHere = (entry) => entry.page === page && entry.lines.some((line) => hasPoint(line, point));
    const add = adds.findLast(({ pages }) => pages.some(isHere));
    const saved = (this.saved.get(path) || []).find(isHere);
    const painted = [...element.querySelectorAll(".highlightAnnotation")].some((highlight) => {
      const area = highlight.getBoundingClientRect();
      return mouse.x >= area.left && mouse.x <= area.right && mouse.y >= area.top && mouse.y <= area.bottom;
    });
    if (!add && !saved && !painted) return false;
    pane.child.destroyAnnotationPopup?.();
    if (this.saving) new Notice("Still saving, try again in a moment.");
    else if (row) {
      const changed = { ...add, rgb: hexToRgb(row.color), heading: row.heading };
      if (add) this.setWaiting(path, { adds: adds.map((entry) => (entry === add ? changed : entry)), removes });
      else new Notice(`Already saved. To change it, press ${this.plugin.settings.removeKey.toUpperCase()} to remove it, then mark it again.`);
    } else if (add) this.setWaiting(path, { adds: adds.filter((entry) => entry !== add), removes });
    else if (saved) this.toggleRemoval(pane.file, page, saved.id);
    else this.unmarkPainted(pane, view.pdfPage, page, point);
    return true;
  }

  async unmarkPainted({ file, viewer }, pdfPage, page, point) {
    const reason = await protection(viewer.pdfDocument);
    if (reason) return void new Notice(`Cannot remove highlights here: ${reason}`);
    const gone = this.gone.get(file.path);
    const hit = (await pdfPage.getAnnotations()).find(
      (annotation) => annotation.subtype === "Highlight" && !gone?.has(annotation.id) && boxesOf(annotation).some((box) => hasPoint(box, point))
    );
    if (hit) await this.toggleRemoval(file, page, hit.id);
  }

  // Doing it again on a removed highlight, before saving, brings it back.
  async toggleRemoval(file, page, id) {
    const before = this.waiting(file.path).removes.find((entry) => entry.id === id);
    const group = before ? [] : await this.quotedWith(file, page, id);
    const { adds, removes } = this.waiting(file.path);
    this.setWaiting(file.path, { adds, removes: before ? removes.filter((entry) => entry.group !== before.group) : [...removes, ...group] });
  }

  // A quote taken across pages has one highlight per page; they go together.
  async quotedWith(file, page, id) {
    const ids = new Map([[id, page]]);
    for (const note of this.notesLinking(file)) {
      for (const line of (await this.app.vault.cachedRead(note)).split("\n")) {
        const links = findLinks(line).filter((link) => this.leadsTo(link, note, file));
        if (links.some((link) => link.id === id && link.page === page)) for (const link of links) ids.set(link.id, link.page);
      }
    }
    return [...ids].map(([other, otherPage]) => ({ id: other, page: otherPage, group: id }));
  }

  // ---- Notes ----

  leadsTo(link, note, file) {
    return this.app.metadataCache.getFirstLinkpathDest(link.path, note.path) === file;
  }

  // Quotes may have been moved, so look in every note that links to the PDF.
  notesLinking(file) {
    return Object.entries(this.app.metadataCache.resolvedLinks)
      .filter(([, targets]) => targets[file.path])
      .map(([path]) => this.app.vault.getAbstractFileByPath(path))
      .filter((note) => note instanceof TFile && note.extension === "md");
  }

  // Notes that claim pages of this PDF in their properties: pdf, pdf_page, pdf_page_end. A note with
  // only a page gets its PDF from the roadmap block that lists it.
  async notesFor(file) {
    const { metadataCache, vault } = this.app;
    const isFile = (link, note) => Boolean(link) && metadataCache.getFirstLinkpathDest(link, note.path) === file;
    const all = vault.getMarkdownFiles().map((note) => ({ note, props: metadataCache.getFileCache(note)?.frontmatter || {} }));
    const claims = all.filter(({ note, props }) => isFile(linkTarget(props.pdf), note));
    const open = all.filter(({ props }) => !linkTarget(props.pdf) && Number(props.pdf_page));
    const listed = open.length ? await this.listedFor(isFile) : new Set();
    return [...claims, ...open.filter(({ note }) => listed.has(note.path))].map(({ note, props }) => ({
      path: note.path,
      first: Number(props.pdf_page) || 1,
      last: Number(props.pdf_page_end) || null,
    }));
  }

  // Paths of the lessons in every roadmap whose block names this PDF.
  async listedFor(isFile) {
    const { metadataCache, vault } = this.app;
    const paths = new Set();
    for (const course of vault.getMarkdownFiles()) {
      const cache = metadataCache.getFileCache(course);
      if (!cache?.links || !cache.sections?.some((section) => section.type === "code")) continue;
      if (!isFile(roadmapPdf(await vault.cachedRead(course)), course)) continue;
      const tasks = new Set((cache.listItems || []).filter((item) => item.task !== undefined).map((item) => item.position.start.line));
      for (const { link, position } of cache.links) {
        const lesson = tasks.has(position.start.line) && metadataCache.getFirstLinkpathDest(link.split("#")[0], course.path);
        if (lesson) paths.add(lesson.path);
      }
    }
    return paths;
  }

  // The note for a page. Without one, a note for the whole PDF is made next to it.
  async noteFor(file, page) {
    const path = noteForPage(await this.notesFor(file), page);
    if (path) return this.app.vault.getAbstractFileByPath(path);
    const folder = file.parent?.path && file.parent.path !== "/" ? `${file.parent.path}/` : "";
    const fallback = normalizePath(`${folder}${file.basename} highlights.md`);
    const existing = this.app.vault.getAbstractFileByPath(fallback);
    if (existing) return existing;
    return this.app.vault.create(fallback, `---\npdf: "[[${file.name}]]"\n---\n# ${file.basename}\n`);
  }

  // Flush anything still unsaved in an open editor, so typing is never overwritten.
  async editNote(note, change) {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view.file?.path === note.path) await leaf.view.save?.();
    }
    await this.app.vault.process(note, change);
  }

  // Returns the names of the notes that got quotes, and whether text was left behind because it had
  // been rewritten outside a quote.
  async updateNotes(file, added, removed) {
    let kept = false;
    const places = [];
    const changes = new Map(); // note -> functions applied to its text, in order
    const plan = (note, change) => changes.set(note, [...(changes.get(note) || []), change]);
    for (const note of removed.length ? this.notesLinking(file) : []) {
      for (const { id, page } of removed) {
        plan(note, (text) => {
          const result = removeQuote(text, (link) => link.id === id && link.page === page && this.leadsTo(link, note, file));
          kept ||= result.kept;
          return result.text;
        });
      }
    }
    const order = [...new Set(this.plugin.settings.keys.map((row) => row.heading).filter(Boolean))];
    for (const { pages, heading, rgb } of added.filter((add) => add.heading).sort(readingOrder)) {
      const note = await this.noteFor(file, pages[0].page);
      places.push(note.basename);
      const links = pages.map(({ page, id }) =>
        this.app.fileManager.generateMarkdownLink(file, note.path, `#page=${page}&annotation=${id}&color=${rgb.join(",")}`, `p. ${page}`)
      );
      const text = joinLines(pages.flatMap(({ lines }) => lines.map((line) => line.text)));
      plan(note, (content) => addQuote(content, `> ${escapeMarkdown(text)} (${links.join(", ")})`, heading, order));
    }
    for (const [note, steps] of changes) await this.editNote(note, (text) => steps.reduce((result, step) => step(result), text));
    return { kept, places };
  }

  // ---- Saving ----

  async saveAll() {
    if (this.saving || !this.count()) return;
    this.saving = true;
    try {
      for (const path of Object.keys(this.pending)) {
        try {
          await this.savePdf(path);
        } catch (error) {
          console.error("Highlight to Note: saving failed", error);
          new Notice(`Highlights not saved: ${error.message}`);
        }
      }
    } finally {
      this.saving = false;
    }
  }

  async savePdf(path) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`${path} was not found.`);
    const { adds, removes } = this.waiting(path);
    const original = new Uint8Array(await this.app.vault.readBinary(file));
    const { bytes, added, removed } = await this.buildPdf(original, adds, removes);
    if (bytes !== original) {
      if (this.plugin.settings.backup) await this.backUp(path, original);
      await this.write(file, bytes);
    }

    const gone = new Set([...(this.gone.get(path) || []), ...removes.map((entry) => entry.id)]);
    this.gone.set(path, gone);
    const saved = added.flatMap(({ rgb, pages }) => pages.map((entry) => ({ ...entry, rgb })));
    this.saved.set(path, [...(this.saved.get(path) || []), ...saved].filter((entry) => !gone.has(entry.id)));
    const now = this.waiting(path); // more may have been marked while saving
    this.setWaiting(path, { adds: now.adds.filter((add) => !adds.includes(add)), removes: now.removes.filter((entry) => !removes.includes(entry)) });

    let result;
    try {
      result = await this.updateNotes(file, added, removes);
    } catch (error) {
      console.error("Highlight to Note: quoting failed", error);
      new Notice(`Saved in the PDF, but the notes could not be updated: ${error.message}`);
      return;
    }
    new Notice(savedMessage({ saved: adds.length, removed: new Set(removes.map((entry) => entry.group)).size, ...result }));
  }

  // Not a public API: pdf.js as bundled with Obsidian, which can write highlights.
  async open(data) {
    const pdfjs = await loadPdfJs();
    try {
      return await pdfjs.getDocument({ data }).promise;
    } catch (error) {
      if (error?.name === "PasswordException") throw new Error("this PDF is password-protected.");
      throw error;
    }
  }

  // Builds the new PDF in memory, then reopens it and checks every change.
  async buildPdf(original, adds, removes) {
    const doc = await this.open(original.slice());
    let saved;
    try {
      const reason = await protection(doc);
      if (reason) throw new Error(reason);
      const before = new Map();
      for (const page of new Set([...adds.flatMap((add) => add.pages.map((entry) => entry.page)), ...removes.map((entry) => entry.page)])) {
        if (page > doc.numPages) throw new Error(`the PDF no longer has a page ${page}.`);
        before.set(page, new Set((await highlightsOn(doc, page)).map((highlight) => highlight.id)));
      }
      const removed = removes.filter((entry) => before.get(entry.page).has(entry.id));
      let n = 0;
      const change = (value) => doc.annotationStorage.setValue(`pdfjs_internal_editor_${n++}`, value);
      for (const { rgb, pages } of adds) for (const { page, lines } of pages) change(highlightData(page, lines, rgb));
      for (const { id, page } of removed) change({ id, deleted: true, pageIndex: page - 1, popupRef: "" });
      const bytes = n ? await doc.saveDocument() : original;
      // Everything that was in the file must still be there, byte for byte.
      if (!startsWith(bytes, original)) throw new Error("the PDF could not be extended safely, so it was left alone.");

      saved = await this.open(bytes.slice());
      if (saved.numPages !== doc.numPages) throw new Error("the new PDF lost pages.");
      const after = new Map();
      for (const page of before.keys()) after.set(page, await highlightsOn(saved, page));
      if (removed.some(({ id, page }) => after.get(page).some((highlight) => highlight.id === id))) throw new Error("a removed highlight is still there.");
      const claimed = new Set();
      const added = adds.map((add) => ({
        heading: add.heading,
        rgb: add.rgb,
        pages: add.pages.map(({ page, lines }) => {
          const { rect } = highlightData(page, lines, add.rgb);
          const off = (highlight) => highlight.rect.reduce((sum, value, i) => sum + Math.abs(value - rect[i]), 0);
          const [match] = after
            .get(page)
            .filter((highlight) => !before.get(page).has(highlight.id) && !claimed.has(highlight.id))
            .sort((a, b) => off(a) - off(b));
          if (!match) throw new Error("a highlight is missing from the new PDF.");
          claimed.add(match.id);
          return { page, lines, id: match.id };
        }),
      }));
      return { bytes, added, removed };
    } finally {
      await doc.loadingTask.destroy();
      await saved?.loadingTask.destroy();
    }
  }

  // One copy of each PDF as it was before its first save. If the file was since replaced by
  // another one, that one gets its own copy.
  async backUp(path, original) {
    const { adapter } = this.app.vault;
    for (let n = 1; ; n++) {
      const copy = normalizePath(`${BACKUP_FOLDER}/${n === 1 ? path : path.replace(/\.pdf$/i, ` (${n}).pdf`)}`);
      if (await adapter.exists(copy)) {
        if (startsWith(original, new Uint8Array(await adapter.readBinary(copy)))) return;
        continue;
      }
      const folder = copy.slice(0, copy.lastIndexOf("/"));
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
      await adapter.writeBinary(copy, original.slice().buffer);
      return;
    }
  }

  // Obsidian reloads a PDF pane when its file changes. The file only grew at the end, so the open
  // pages stay valid and the reload is skipped for this one write.
  async write(file, bytes) {
    const views = this.panes().filter((pane) => pane.file === file).map((pane) => pane.view);
    const mtime = Date.now();
    this.ownWrite = { path: file.path, mtime };
    for (const view of views) {
      view.onLoadFile = async function (loaded) {
        if (loaded === file && this.file === file && file.stat.mtime === mtime) return;
        await Object.getPrototypeOf(this).onLoadFile.call(this, loaded);
      };
    }
    let ref;
    try {
      const seen = new Promise((resolve) => {
        ref = this.app.vault.on("modify", (changed) => changed === file && resolve());
        window.setTimeout(resolve, 3000);
      });
      await this.app.vault.modifyBinary(file, bytes.slice().buffer, { mtime });
      await seen;
    } finally {
      this.app.vault.offref(ref);
      for (const view of views) delete view.onLoadFile;
    }
  }
}

// Why a PDF must not be changed, or null.
async function protection(doc) {
  const { info } = await doc.getMetadata();
  if (info.IsSignaturesPresent) return "this PDF is signed, and changing it would break the signature.";
  if (info.EncryptFilterName) return "this PDF is protected.";
  return null;
}

// ---- Coloured quotes ----

const lineColor = (line) => (line.startsWith(">") && findLinks(line)[0]?.color) || null;

// Colours the bar beside each quote in the editor, like its highlight.
function quoteColors() {
  const { Decoration, ViewPlugin } = require("@codemirror/view");
  const { RangeSetBuilder } = require("@codemirror/state");
  const build = (view) => {
    const builder = new RangeSetBuilder();
    for (const { from, to } of view.visibleRanges) {
      for (let at = from; at <= to; ) {
        const line = view.state.doc.lineAt(at);
        const color = lineColor(line.text);
        if (color) builder.add(line.from, line.from, Decoration.line({ attributes: { class: "htn-quote", style: `--htn-color: rgb(${color})` } }));
        at = line.to + 1;
      }
    }
    return builder.finish();
  };
  return ViewPlugin.define(
    (view) => ({
      decorations: build(view),
      update(update) {
        if (update.docChanged || update.viewportChanged) this.decorations = build(update.view);
      },
    }),
    { decorations: (value) => value.decorations }
  );
}

// The same in reading view.
function colorQuotes(element) {
  for (const quote of element.querySelectorAll("blockquote")) {
    const href = quote.querySelector('a.internal-link[data-href*="&annotation="]')?.dataset.href;
    if (!href) continue;
    quote.addClass("htn-quote");
    quote.style.setProperty("--htn-color", `rgb(${linkColor(href)})`);
  }
}

// ---- Settings ----

// What is wrong with the keys, or null.
function keyProblem({ keys, saveKey, removeKey }) {
  const all = [...keys.map((row) => row.key), saveKey];
  if ([...all, removeKey].some((key) => !/^[\p{Ll}\p{N}]$/u.test(key))) return "Every key must be one letter or digit.";
  const twice = all.find((key, i) => all.indexOf(key) !== i);
  if (twice) return `${twice.toUpperCase()} is used twice.`;
  if (removeKey === saveKey) return "Save and remove need different keys.";
  return null;
}

class HighlightSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    const draft = structuredClone(plugin.settings);
    const problem = createDiv("htn-problem");
    // Keys that clash are shown but not saved, so the last working set stays in use.
    const save = async () => {
      const wrong = keyProblem(draft);
      problem.setText(wrong ? `${wrong} Not saved yet.` : "");
      if (!wrong) await plugin.saveSettings(structuredClone(draft));
    };
    const keyInput = (text, value, set) => {
      text.setValue(value.toUpperCase()).onChange((typed) => {
        set(typed.trim().toLowerCase());
        save();
      });
      text.inputEl.maxLength = 1;
      text.inputEl.addClass("htn-key");
      text.inputEl.setAttribute("aria-label", "Key");
    };

    new Setting(containerEl).setName("Highlight keys").setHeading().setDesc("Select text in a PDF and press a key. Leave the heading empty to highlight in the PDF only.");
    draft.keys.forEach((row, i) => {
      new Setting(containerEl)
        .setClass("htn-row")
        .addText((text) => keyInput(text, row.key, (key) => (row.key = key)))
        .addColorPicker((picker) =>
          picker.setValue(row.color).onChange((color) => {
            row.color = color;
            save();
          })
        )
        .addText((text) => {
          text.setPlaceholder("PDF only").setValue(row.heading || "").onChange((heading) => {
            row.heading = heading.replace(/^#+\s*/, "").trim() || null;
            save();
          });
          text.inputEl.setAttribute("aria-label", "Heading to quote under");
        })
        .addExtraButton((button) =>
          button.setIcon("trash-2").setTooltip("Delete this key").onClick(async () => {
            draft.keys.splice(i, 1);
            await save();
            if (!keyProblem(draft)) this.display();
          })
        );
    });
    new Setting(containerEl).addButton((button) =>
      button.setButtonText("Add a key").onClick(async () => {
        const free = [..."abcefijlmnopqtuvwxyz123456789"].find((key) => ![...draft.keys.map((row) => row.key), draft.saveKey, draft.removeKey].includes(key));
        draft.keys.push({ key: free, color: "#d8b9ff", heading: "Key ideas" });
        await save();
        if (!keyProblem(draft)) this.display();
      })
    );
    containerEl.append(problem);

    new Setting(containerEl).setName("Other").setHeading();
    new Setting(containerEl).setName("Save key").setDesc("Writes all waiting highlights to the PDF and your notes.").addText((text) => keyInput(text, draft.saveKey, (key) => (draft.saveKey = key)));
    new Setting(containerEl)
      .setName("Remove key")
      .setDesc("Click a highlight, then press this. It may also be one of the highlight keys.")
      .addText((text) => keyInput(text, draft.removeKey, (key) => (draft.removeKey = key)));
    new Setting(containerEl)
      .setName("Keep the original PDF")
      .setDesc(`Before the first save, copies the PDF to ${BACKUP_FOLDER} in your vault.`)
      .addToggle((toggle) =>
        toggle.setValue(draft.backup).onChange((backup) => {
          draft.backup = backup;
          save();
        })
      );
  }
}

// ---- Plugin ----

module.exports = class HighlightToNotePlugin extends Plugin {
  async onload() {
    this.settings = { ...structuredClone(DEFAULT_SETTINGS), ...(await this.loadData()) };
    this.highlighter = new Highlighter(this);
    this.register(() => {
      const waiting = waitingText(this.highlighter.counts());
      if (waiting) new Notice(`Highlight to Note is off with ${waiting}. Switch it on again to save.`, 10000);
      this.highlighter.stop();
    });
    this.commandIds = [];

    this.statusBar = this.addStatusBarItem();
    this.statusBar.addClass("mod-clickable");
    this.statusBar.setAttribute("aria-label", "Save into the PDF and your notes");
    this.statusBar.setAttribute("data-tooltip-position", "top");
    this.statusBar.addEventListener("click", () => this.highlighter.saveAll());

    this.applySettings();
    this.addSettingTab(new HighlightSettingTab(this.app, this));
    this.registerEditorExtension(quoteColors());
    this.registerMarkdownPostProcessor(colorQuotes);

    const { vault, workspace } = this.app;
    const watch = () => this.highlighter.watch();
    workspace.onLayoutReady(() => {
      watch();
      this.highlighter.refreshStale().catch((error) => console.error("Highlight to Note: refresh failed", error));
    });
    this.registerEvent(workspace.on("layout-change", watch));
    this.registerEvent(workspace.on("file-open", watch));
    this.registerInterval(window.setInterval(watch, 2000)); // a PDF may finish loading after those events
    this.registerEvent(vault.on("modify", (file) => this.highlighter.onModify(file)));
    this.registerEvent(vault.on("rename", (file, oldPath) => this.highlighter.onRename(file, oldPath)));
    this.registerEvent(vault.on("delete", (file) => this.highlighter.onDelete(file)));

    const listen = (doc) => {
      this.registerDomEvent(doc, "keydown", (event) => this.onKey(doc, event));
      this.registerDomEvent(doc, "pointermove", (event) => (this.mouse = { doc, x: event.clientX, y: event.clientY }));
    };
    listen(document);
    this.registerEvent(workspace.on("window-open", (_, win) => listen(win.document)));
  }

  async saveSettings(settings) {
    this.settings = settings;
    await this.saveData(settings);
    this.applySettings();
  }

  // Commands let people set their own hotkeys on top of the plain keys.
  applySettings() {
    for (const id of this.commandIds) this.removeCommand(id);
    this.commandIds = [];
    const add = (command) => {
      this.commandIds.push(command.id); // before addCommand, which puts the plugin's id in front
      this.addCommand(command);
    };
    for (const row of this.settings.keys) {
      add({
        id: `highlight-${row.key}`,
        name: `Highlight the selected PDF text (${row.key.toUpperCase()}, ${row.heading ? `quote under ${row.heading}` : "PDF only"})`,
        checkCallback: (checking) => {
          if (!this.highlighter.target(activeDocument)) return false;
          if (!checking) this.highlighter.mark(activeDocument, row);
          return true;
        },
      });
    }
    add({
      id: "save-highlights",
      name: "Save highlights",
      checkCallback: (checking) => {
        if (!this.highlighter.count()) return false;
        if (!checking) this.highlighter.saveAll();
        return true;
      },
    });
    this.showWaiting();
  }

  // Plain keys, never while something is being typed into.
  onKey(doc, event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    const focused = doc.activeElement;
    if (focused?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(focused?.tagName)) return;
    const { keys, saveKey, removeKey } = this.settings;
    const key = event.key.toLowerCase();
    const row = keys.find((candidate) => candidate.key === key);
    let used = false;
    if (key === saveKey) {
      used = this.app.workspace.getMostRecentLeaf()?.view.getViewType() === "pdf" && this.highlighter.count() > 0;
      if (used) this.highlighter.saveAll();
    } else if (row && this.highlighter.target(doc)) {
      used = this.highlighter.mark(doc, row);
    } else if (row || key === removeKey) {
      used = this.highlighter.change(doc, key === removeKey ? null : row);
    }
    if (!used) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  showWaiting() {
    const waiting = waitingText(this.highlighter.counts());
    this.statusBar.toggle(Boolean(waiting));
    this.statusBar.setText(`${waiting} · ${this.settings.saveKey.toUpperCase()} to save`);
  }
};
module.exports.internals = {
  DEFAULT_SETTINGS, addQuote, dropRunningLines, escapeMarkdown, findLinks, hexToRgb, highlightLink, joinLines, keyProblem, lineColor, linkColor, linkTarget, noteForPage, removeQuote, roadmapPdf, savedMessage, toLines, waitingText, wordEnd, wordStart,
};
