// Browser modules used by the isolated Playwright acceptance runner.
export { loadTasks, saveTask } from "./task-store";
export { searchRow, searchRows, timelineRows } from "./projection";
export { issueEditorConfirmation, runEditorTool } from "@/lib/ad-runtime/host";
export { verifyRenderedVideo } from "@/lib/ad-timeline/verify-export";
