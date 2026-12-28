import { MEMORIES_TOOLS } from "./memories.js";
import { PROJECTS_TOOLS } from "./projects.js";
import { TASKS_TOOLS } from "./tasks.js";
import { GROUPS_TOOLS } from "./groups.js";
import { FILES_TOOLS } from "./files.js";
import { COMM_TOOLS } from "./comm.js";
import { COMM_FICHES_TOOLS } from "./comm-fiches.js";
import { COMM_SEND_TOOLS } from "./comm-send.js";
import { CALLS_TOOLS } from "./calls.js";

// Ordre d'exposition dans tools/list.
export const TOOLS = { ...MEMORIES_TOOLS, ...PROJECTS_TOOLS, ...TASKS_TOOLS, ...GROUPS_TOOLS, ...FILES_TOOLS, ...COMM_TOOLS, ...COMM_FICHES_TOOLS, ...COMM_SEND_TOOLS, ...CALLS_TOOLS };
