export class DialogManager {
  constructor(backdrop, documentObject = globalThis.document) {
    this.backdrop = backdrop;
    this.document = documentObject;
    this.previousFocus = null;
  }

  show(id) {
    this.previousFocus = this.document.activeElement;
    this.backdrop.hidden = false;
    for (const modal of this.backdrop.querySelectorAll(".modal")) modal.hidden = modal.id !== id;
    const active = this.backdrop.querySelector(`#${globalThis.CSS?.escape?.(id) || id}`);
    const focusTarget = active && (active.querySelector("[autofocus]") || active.querySelector("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])") || active);
    if (focusTarget === active && !active.hasAttribute("tabindex")) active.setAttribute("tabindex", "-1");
    focusTarget?.focus();
  }

  close() {
    this.backdrop.hidden = true;
    this.previousFocus?.focus?.();
    this.previousFocus = null;
  }

  handleKeydown(event) {
    if (this.backdrop.hidden) return false;
    const modal = this.backdrop.querySelector(".modal:not([hidden])");
    const focusable = modal ? [...modal.querySelectorAll("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")] : [];
    if (event.key === "Escape") { event.preventDefault(); this.close(); return true; }
    if (event.key === "Tab" && focusable.length) {
      const first = focusable[0]; const last = focusable.at(-1);
      if (event.shiftKey && this.document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && this.document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    return true;
  }
}
