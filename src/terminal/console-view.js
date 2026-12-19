function timeLabel() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const MAX_CONSOLE_LINES = 400;
const MAX_PROBLEM_LINES = 200;
const MAX_CONSOLE_MESSAGE_CHARS = 4096;

export class ConsoleView {
  constructor({ output, problems, problemCount, runtimeLabel, documentObject = globalThis.document }) {
    this.output = output;
    this.problems = problems;
    this.problemCount = problemCount;
    this.runtimeLabel = runtimeLabel;
    this.documentObject = documentObject;
    this.editorProblemCount = 0;
  }

  append(message, type = "output") {
    if (this.output.querySelector(".console-welcome")) this.output.replaceChildren();
    const line = this.#line(message, type);
    this.#appendBounded(this.output, line, MAX_CONSOLE_LINES);
    this.output.scrollTop = this.output.scrollHeight;
    if (type === "error") {
      if (this.problems.querySelector(".console-welcome")) this.problems.replaceChildren();
      this.#appendBounded(this.problems, this.#line(message, type), MAX_PROBLEM_LINES);
      this.#updateProblemCount();
    }
  }

  clear() {
    this.output.innerHTML = '<div class="console-welcome"><span class="console-prompt">›</span> Run a file to open its terminal output here.</div>';
    this.problems.replaceChildren();
    this.problems.innerHTML = '<div class="console-welcome"><span class="console-prompt">✓</span> No runtime errors.</div>';
    this.#updateProblemCount();
  }

  setEditorProblemCount(count) {
    this.editorProblemCount = Math.max(0, Number(count) || 0);
    this.#updateProblemCount();
  }

  setRuntimeLabel(value) {
    this.runtimeLabel.textContent = value;
  }

  #line(message, type) {
    const line = this.documentObject.createElement("div");
    line.className = `console-line ${type}`;
    const time = this.documentObject.createElement("span");
    time.className = "console-time";
    time.textContent = timeLabel();
    const content = this.documentObject.createElement("span");
    content.className = "console-message";
    const text = String(message);
    content.textContent = text.length > MAX_CONSOLE_MESSAGE_CHARS
      ? `${text.slice(0, MAX_CONSOLE_MESSAGE_CHARS)}… [message truncated]`
      : text;
    line.append(time, content);
    return line;
  }

  #appendBounded(container, line, limit) {
    container.append(line);
    let removed = false;
    while (container.querySelectorAll(".console-line").length > limit) {
      const oldest = [...container.children].find((item) => item.classList.contains("console-line") && !item.classList.contains("console-truncated"));
      if (!oldest) break;
      oldest.remove();
      removed = true;
    }
    if (removed && !container.querySelector(".console-truncated")) {
      const notice = this.#line("Older output was omitted because the panel reached its history limit.", "info");
      notice.classList.add("console-truncated");
      container.prepend(notice);
      while (container.querySelectorAll(".console-line").length > limit) {
        const oldest = [...container.children].find((item) => item.classList.contains("console-line") && !item.classList.contains("console-truncated"));
        if (!oldest) break;
        oldest.remove();
      }
    }
  }

  #updateProblemCount() {
    const runtimeCount = this.problems.querySelectorAll(".console-line.error").length;
    const total = runtimeCount + this.editorProblemCount;
    this.problemCount.textContent = String(total);
    this.problemCount.hidden = total === 0;
  }
}
