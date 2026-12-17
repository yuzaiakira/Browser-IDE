const SETTINGS_KEYS = Object.freeze({
  runtimeEndpoint: "browser-ide-runtime-endpoint",
  runtimeCatalogEndpoint: "browser-ide-runtime-catalog-endpoint",
  runtimeLanguage: "browser-ide-runtime-language",
  runtimeVersion: "browser-ide-runtime-version"
});

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function loadRuntimeSettings(storage, defaultEndpoint, defaultCatalogEndpoint = "") {
  const target = resolveStorage(storage);
  const read = (key, fallback) => {
    try {
      return target?.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  };
  return {
    runtimeEndpoint: read(SETTINGS_KEYS.runtimeEndpoint, defaultEndpoint),
    runtimeCatalogEndpoint: read(SETTINGS_KEYS.runtimeCatalogEndpoint, defaultCatalogEndpoint),
    runtimeLanguage: read(SETTINGS_KEYS.runtimeLanguage, "auto"),
    runtimeVersion: read(SETTINGS_KEYS.runtimeVersion, "*")
  };
}

export function saveRuntimeSettings(storage, settings) {
  const target = resolveStorage(storage);
  if (!target) return { saved: false, error: new Error("Browser storage is unavailable.") };
  try {
    target.setItem(SETTINGS_KEYS.runtimeEndpoint, settings.runtimeEndpoint);
    target.setItem(SETTINGS_KEYS.runtimeCatalogEndpoint, settings.runtimeCatalogEndpoint || "");
    target.setItem(SETTINGS_KEYS.runtimeLanguage, settings.runtimeLanguage);
    target.setItem(SETTINGS_KEYS.runtimeVersion, settings.runtimeVersion);
    return { saved: true };
  } catch (error) {
    return { saved: false, error };
  }
}
