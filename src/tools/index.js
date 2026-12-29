import { createRunCommandTool } from './run-command.js';
import { createFileTools } from './file-tools.js';

/**
 * Default tool set for a run: run_command + file tools (read_file, write_file,
 * list_files). All are confined to toolContext.dir by the tools themselves.
 */
export function createDefaultTools() {
  return [createRunCommandTool(), ...createFileTools()];
}

export { createRunCommandTool } from './run-command.js';
export {
  createFileTools,
  createReadFileTool,
  createWriteFileTool,
  createListFilesTool,
  resolveSafePath,
} from './file-tools.js';
