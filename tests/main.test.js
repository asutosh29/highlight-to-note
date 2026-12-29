const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const load = Module._load;
Module._load = (name, ...rest) => (name === "obsidian" ? { Plugin: class {}, PluginSettingTab: class {}, TFile: class {} } : load(name, ...rest));
const lib = require("../main.js").internals;

const link = (id, page = 58, color = "") => `[[book.pdf#page=${page}&annotation=${id}${color}|p. ${page}]]`;
const is = (id) => (found) => found.id === id;

test("a selection inside a word takes the whole word", () => {
  const text = "at any instant, so";
  assert.equal(lib.wordStart(text, 4), 3);
  assert.equal(lib.wordStart(text, 2), 2);
  assert.equal(lib.wordEnd(text, 9), 14);
  assert.equal(lib.wordEnd(text, 14), 14);
});

test("pieces on one line are joined, columns are not", () => {
  const piece = (text, left, right, top) => ({ text, left, right, top, bottom: top + 0.02 });
  const lines = lib.toLines([piece("one", 0.1, 0.2, 0.5), piece(" ", 0.2, 0.21, 0.5), piece("two", 0.21, 0.3, 0.501), piece("right column", 0.6, 0.8, 0.5), piece("next", 0.6, 0.7, 0.53)]);
  assert.deepEqual(lines.map((line) => line.text), ["one two", "right column", "next"]);
});

test("headers and footers are dropped only between pages", () => {
  const line = (text, top) => ({ text, left: 0.1, right: 0.9, top, bottom: top + 0.015 });
  const body = [line("a", 0.8), line("b", 0.817)];
  const footer = line("12", 0.95);
  const header = line("Title", 0.05);
  const next = [line("c", 0.12), line("d", 0.137)];
  const texts = (pages) => lib.dropRunningLines(pages).map(({ lines }) => lines.map(({ text }) => text).join(""));
  assert.deepEqual(texts([{ page: 1, lines: [...body, footer] }, { page: 2, lines: [header, ...next] }]), ["ab", "cd"]);
  assert.deepEqual(texts([{ page: 1, lines: [...body, footer] }]), ["ab12"]);
  const tight = [line("x", 0.93), line("y", 0.947)];
  assert.deepEqual(texts([{ page: 1, lines: tight }, { page: 2, lines: [line("p", 0.03), line("q", 0.047)] }]), ["xy", "pq"]);
});

test("printed lines become one paragraph", () => {
  assert.equal(lib.joinLines(["The definition, infor-", "mally: a high-", "level view", "of the ﬁle"]), "The definition, informally: a high-level view of the file");
  assert.equal(lib.joinLines(["日本", "語"]), "日本語");
});

test("quoted text cannot turn into Markdown", () => {
  assert.equal(lib.escapeMarkdown("# *a* [b] %%c%%"), "\\# \\*a\\* \\[b\\] \\%\\%c\\%\\%");
  assert.equal(lib.escapeMarkdown("1. first"), "1\\. first");
});

test("quotes go to the end of their section, new sections in order", () => {
  const order = ["Definitions", "Key ideas"];
  let note = "# T\n\n## Key ideas\n\nmine\n\n## Explain\n";
  note = lib.addQuote(note, "> d1", "Definitions", order);
  note = lib.addQuote(note, "> k", "Key ideas", order);
  note = lib.addQuote(note, "> d2", "Definitions", order);
  assert.equal(note, "# T\n\n## Definitions\n\n> d1\n\n> d2\n\n## Key ideas\n\nmine\n\n> k\n\n## Explain\n");
  assert.equal(lib.addQuote("x\n", "> q", "Key ideas", order), "x\n\n## Key ideas\n\n> q\n");
  assert.equal(lib.addQuote("", "> q", "Key ideas", order), "## Key ideas\n\n> q\n");
});

test("headings inside code are not sections", () => {
  const note = "## Key ideas\n\n```\n## Not this\n```\n\n## End\n";
  assert.equal(lib.addQuote(note, "> q", "Key ideas"), "## Key ideas\n\n```\n## Not this\n```\n\n> q\n\n## End\n");
});

test("links are found in both link styles", () => {
  const found = lib.findLinks("a [[my book.pdf#page=3&annotation=7R&color=1,2,3|p. 3]] b [p. 4](dir/my%20book%20(2).pdf#page=4&annotation=8R)");
  assert.deepEqual(found.map(({ path, page, id, color }) => [path, page, id, color]), [["my book.pdf", 3, "7R", "1,2,3"], ["dir/my book (2).pdf", 4, "8R", "255,240,130"]]);
});

test("removing a quote handles edits", () => {
  const remove = (note, id) => lib.removeQuote(note, is(id));
  assert.deepEqual(remove(`a\n\n> x (${link("9R")})\n\nb`, "9R"), { text: "a\n\nb", kept: false });
  assert.equal(remove(`> other (${link("8R")})\n> x\n> y (${link("9R")})\n> mine\n`, "9R").text, `> other (${link("8R")})\n> mine\n`);
  assert.deepEqual(remove(`- my words (${link("9R")})\n`, "9R"), { text: "- my words\n", kept: true });
  assert.equal(remove(`- w (${link("9R")}, ${link("8R")})`, "9R").text, `- w (${link("8R")})`);
  assert.equal(remove("- w ([p. 1](b.pdf#page=1&annotation=9R))", "9R").text, "- w");
  assert.equal(remove("none", "9R").text, "none");
});

test("a page belongs to the last note that starts before it", () => {
  const notes = [{ path: "b", first: 58, last: null }, { path: "a", first: 46, last: null }, { path: "c", first: 69, last: 82 }];
  assert.equal(lib.noteForPage(notes, 45), null);
  assert.equal(lib.noteForPage(notes, 57), "a");
  assert.equal(lib.noteForPage(notes, 58), "b");
  assert.equal(lib.noteForPage(notes, 83), null);
});

test("the default keys are valid and clashes are caught", () => {
  assert.equal(lib.keyProblem(lib.DEFAULT_SETTINGS), null);
  assert.match(lib.keyProblem({ ...lib.DEFAULT_SETTINGS, saveKey: "d" }), /D is used twice/);
  assert.match(lib.keyProblem({ ...lib.DEFAULT_SETTINGS, removeKey: "" }), /one letter/);
  assert.match(lib.keyProblem({ ...lib.DEFAULT_SETTINGS, removeKey: "s" }), /different keys/);
});

test("colours may be numbers, a name, or missing", () => {
  assert.equal(lib.linkColor("&color=1,2,3"), "1,2,3");
  assert.equal(lib.linkColor("&color=blue"), "150,205,255");
  assert.equal(lib.linkColor("&color=Green"), "170,232,160");
  assert.equal(lib.linkColor(""), "255,240,130");
  assert.equal(lib.linkColor("&color=mauve"), "255,240,130");
});

test("only quote lines get a colour", () => {
  const colored = link("9R", 58, "&color=150,205,255");
  assert.equal(lib.lineColor(`> x (${colored})`), "150,205,255");
  assert.equal(lib.lineColor(`x (${colored})`), null);
  assert.equal(lib.lineColor("> no link"), null);
  assert.deepEqual(lib.hexToRgb("#96cdff"), [150, 205, 255]);
});

test("the save message names the notes", () => {
  assert.equal(lib.savedMessage({ saved: 4, removed: 0, places: ["RS 2", "RS 3", "RS 2", "RS 3"] }), "4 highlights saved: 2 in RS 2, 2 in RS 3");
  assert.equal(lib.savedMessage({ saved: 1, removed: 0, places: ["RS 2"] }), "1 highlight saved in RS 2");
  assert.equal(lib.savedMessage({ saved: 3, removed: 0, places: ["RS 2", "RS 2"] }), "3 highlights saved: 2 in RS 2, 1 in the PDF only");
  assert.equal(lib.savedMessage({ saved: 1, removed: 0, places: [] }), "1 highlight saved in the PDF only");
  assert.equal(lib.savedMessage({ saved: 1, removed: 2, places: ["RS 2"] }), "1 highlight saved in RS 2. 2 removed");
  assert.equal(lib.savedMessage({ saved: 0, removed: 1, places: [], kept: true }), "1 removed. Text you rewrote stays in the note.");
});

test("the pdf property may keep its quote marks", () => {
  for (const value of ["book.pdf", "[[book.pdf]]", '"[[book.pdf]]"', "'book.pdf'", "[[book.pdf#page=2|Book]]", ' "[[book.pdf]]" ']) assert.equal(lib.linkTarget(value), "book.pdf");
  for (const value of [undefined, null, 3, "", '""', [["book.pdf"]]]) assert.equal(lib.linkTarget(value), null);
});

test("a roadmap block can name the PDF for its lessons", () => {
  const note = (block) => `# Course\n\n\`\`\`roadmap\n${block}\n\`\`\`\n\n## A\npdf: other.pdf\n`;
  assert.equal(lib.roadmapPdf(note("tags: purple\npdf: my book.pdf   # one PDF for all")), "my book.pdf");
  assert.equal(lib.roadmapPdf(note('pdf: "[[book.pdf]]"')), "book.pdf");
  assert.equal(lib.roadmapPdf(note("tags: purple")), null);
  assert.equal(lib.roadmapPdf("```yaml\npdf: book.pdf\n```\n"), null);
});

test("waiting highlights and removals are told apart", () => {
  assert.equal(lib.waitingText({ adds: 1, removes: 0 }), "1 unsaved highlight");
  assert.equal(lib.waitingText({ adds: 0, removes: 1 }), "1 to remove");
  assert.equal(lib.waitingText({ adds: 2, removes: 1 }), "2 unsaved highlights, 1 to remove");
});

test("a link to a highlight names its page and id", () => {
  assert.deepEqual(lib.highlightLink("#page=12&annotation=28R&color=150,205,255"), { page: 12, id: "28R" });
  assert.deepEqual(lib.highlightLink("page=1&annotation=2R"), { page: 1, id: "2R" });
  for (const subpath of [undefined, null, "", "#page=3", "#annotation=2R", "#page=3&selection=1,2,3,4"]) assert.equal(lib.highlightLink(subpath), null);
});
