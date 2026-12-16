function timeLabel() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export class ConsoleView {
  constructor({ output, problems, problemCount, runtimeLabel }) {
    this.output = output;
    this.problems = problems;
    this.problemCount = problemCount;
    this.runtimeLabel = runtimeLabel;
  }

  append(message, type = "output") {
    if (this.output.querySelector(".console-welcome")) this.output.replaceChildren();
    const line = this.#line(message, type);
    this.output.append(line);
    this.output.scrollTop = this.output.scrollHeight;
    if (type === "error") {
      if (this.problems.querySelector(".console-welcome")) this.problems.replaceChildren();
      this.problems.append(this.#line(message, type));
      this.problemCount.textContent = String(this.problems.querySelectorAll(".console-line.error").length);
      this.problemCount.hidden = false;
    }
  }

  clear() {
    this.output.innerHTML = '<div class="console-welcome"><span class="console-prompt">›</span> Run a file to open its terminal output here.</div>';
    this.problems.innerHTML = '<div class="console-welcome"><span class="console-prompt">✓</span> No problems detected.</div>';
    this.problemCount.hidden = true;
  }

  setRuntimeLabel(value) {
    this.runtimeLabel.textContent = value;
  }

  #line(message, type) {
    const line = document.createElement("div");
    line.className = `console-line ${type}`;
    const time = document.createElement("span");
    time.className = "console-time";
    time.textContent = timeLabel();
    const content = document.createElement("span");
    content.className = "console-message";
    content.textContent = String(message);
    line.append(time, content);
    return line;
  }
}
