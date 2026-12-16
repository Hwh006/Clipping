// bun test --preload ./script/evals/wasm-preload.mjs ./apps/web/src/lib/ad-timeline/
// Bun 1.2 treats the bundler-target WASM import as a path. Use the same
// wasm-bindgen glue and renderer binary as the browser, including its start hook.
import { mock } from "bun:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const entry = pathToFileURL(createRequire(import.meta.url).resolve("opencut-wasm"));
const glue = await import(new URL("./opencut_wasm_bg.js", entry).href);
const bytes = await Bun.file(new URL("./opencut_wasm_bg.wasm", entry)).arrayBuffer();
const { instance } = await WebAssembly.instantiate(bytes, { "./opencut_wasm_bg.js": glue });
glue.__wbg_set_wasm(instance.exports);
instance.exports.__wbindgen_start();
mock.module("opencut-wasm", () => glue);
