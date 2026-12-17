import { describeRemoteEndpoint, discoverRemoteRuntimes, supportedRemoteLanguages } from "./remote-executor.js";

export function createRemoteRuntimeController({
  $,
  documentObject = document,
  getExecutionEndpoint,
  discover = discoverRemoteRuntimes,
  describeEndpoint = describeRemoteEndpoint,
  supportedLanguages = supportedRemoteLanguages
}) {
  let abortController = null;
  let catalog = null;

  function renderVersions() {
    const language = $("#runtime-language").value;
    const list = $("#runtime-version-options");
    list.replaceChildren();
    if (!catalog || !supportedLanguages.includes(language)) return;
    const versions = [...new Set(catalog.runtimes
      .filter((runtime) => runtime.language === language || runtime.aliases.includes(language))
      .map((runtime) => runtime.version))];
    list.replaceChildren(...versions.map((version) => {
      const option = documentObject.createElement("option");
      option.value = version;
      return option;
    }));
  }

  async function discoverAvailable() {
    const endpoint = $("#runtime-catalog-endpoint").value.trim();
    const button = $("[data-action=\"discover-runtimes\"]");
    const cancel = $("[data-action=\"cancel-runtime-discovery\"]");
    const status = $("#runtime-discovery-status");
    if (!endpoint) {
      status.textContent = "Enter a runtime catalog URL first.";
      status.classList.add("is-error");
      return;
    }
    const controller = new AbortController();
    abortController = controller;
    button.disabled = true;
    cancel.hidden = false;
    status.classList.remove("is-error", "is-success");
    status.textContent = `Contacting ${describeEndpoint(endpoint)} for its runtime catalog… No workspace files are sent.`;
    try {
      catalog = await discover({
        endpoint: getExecutionEndpoint(),
        catalogEndpoint: endpoint,
        signal: controller.signal
      });
      for (const option of $("#runtime-language").options) {
        if (option.value !== "auto") option.disabled = !catalog.supportedLanguages.includes(option.value);
      }
      if ($("#runtime-language").selectedOptions[0]?.disabled) $("#runtime-language").value = "auto";
      renderVersions();
      status.textContent = `Connected to ${describeEndpoint(endpoint)}. Runtime and version listing are supported; ${catalog.runtimes.length} version(s) across ${catalog.supportedLanguages.length} supported language(s). File execution support is provider-specific.`;
      status.classList.add("is-success");
    } catch (error) {
      if (error?.name === "AbortError") {
        status.textContent = "Runtime discovery canceled.";
      } else {
        catalog = null;
        for (const option of $("#runtime-language").options) option.disabled = false;
        renderVersions();
        status.textContent = `${error.message || error} No project source was sent.`;
        status.classList.add("is-error");
      }
    } finally {
      if (abortController === controller) abortController = null;
      button.disabled = false;
      cancel.hidden = true;
    }
  }

  function cancel() { abortController?.abort(); }

  return { discover: discoverAvailable, cancel, renderVersions, get catalog() { return catalog; } };
}
