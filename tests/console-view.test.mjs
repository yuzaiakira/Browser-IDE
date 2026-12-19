import assert from "node:assert/strict";
import test from "node:test";
import { ConsoleView } from "../src/terminal/console-view.js";

class FakeElement {
  children = [];
  className = "";
  textContent = "";
  hidden = false;
  scrollTop = 0;
  parent = null;

  get classList() {
    return {
      contains: (name) => this.className.split(/\s+/).includes(name),
      add: (name) => { if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim(); }
    };
  }

  get scrollHeight() { return this.children.length; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  prepend(...children) { for (const child of [...children].reverse()) { child.parent = this; this.children.unshift(child); } }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  replaceChildren() { this.children = []; }
  querySelector(selector) { return this.children.find((child) => matches(child, selector)) || null; }
  querySelectorAll(selector) { return this.children.filter((child) => matches(child, selector)); }
}

function matches(element, selector) {
  if (selector === ".console-welcome") return element.classList.contains("console-welcome");
  if (selector === ".console-truncated") return element.classList.contains("console-truncated");
  if (selector === ".console-line") return element.classList.contains("console-line");
  if (selector === ".console-line.error") return element.classList.contains("console-line") && element.classList.contains("error");
  return false;
}

function createView() {
  const output = new FakeElement();
  const problems = new FakeElement();
  const problemCount = new FakeElement();
  const runtimeLabel = new FakeElement();
  const view = new ConsoleView({ output, problems, problemCount, runtimeLabel, documentObject: { createElement: () => new FakeElement() } });
  return { view, output, problems, problemCount };
}

test("console output and problem rows remain bounded and explain when old rows are omitted", () => {
  const { view, output, problems, problemCount } = createView();
  view.setEditorProblemCount(3);

  for (let index = 0; index < 500; index += 1) view.append(`error ${index}`, "error");

  assert.equal(output.querySelectorAll(".console-line").length, 400);
  assert.equal(problems.querySelectorAll(".console-line").length, 200);
  assert.equal(problems.querySelectorAll(".console-line.error").length, 199);
  assert.equal(output.children[0].classList.contains("console-truncated"), true);
  assert.equal(problems.children[0].classList.contains("console-truncated"), true);
  assert.equal(problemCount.textContent, "202");
});

test("console messages are truncated before entering the DOM", () => {
  const { view, output } = createView();
  view.append("x".repeat(50_000));
  const message = output.children[0].children[1].textContent;
  assert.ok(message.length < 4200);
  assert.match(message, /\[message truncated\]$/);
});
