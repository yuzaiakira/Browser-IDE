import { extension } from "../shared/paths.js";
import { fileLanguage } from "./languages.js";

export async function languageExtension(path) {
  const ext = extension(path);
  const language = fileLanguage(path);
  if (language === "javascript") {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ jsx: ["jsx", "tsx"].includes(ext), typescript: ["ts", "tsx"].includes(ext) });
  }
  if (language === "python") return (await import("@codemirror/lang-python")).python();
  if (language === "html") return (await import("@codemirror/lang-html")).html();
  if (language === "css") return (await import("@codemirror/lang-css")).css();
  if (language === "json") return (await import("@codemirror/lang-json")).json();
  if (language === "markdown") return (await import("@codemirror/lang-markdown")).markdown();
  if (language === "java") return (await import("@codemirror/lang-java")).java();
  if (language === "cpp" || language === "c") return (await import("@codemirror/lang-cpp")).cpp();
  if (language === "rust") return (await import("@codemirror/lang-rust")).rust();
  if (language === "go") return (await import("@codemirror/lang-go")).go();
  return [];
}
