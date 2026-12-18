#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkflowError } from './issue.mjs';
import { createWorkflow } from './workflow.mjs';

function usage() {
  console.log('Usage: node tools/task-board/cli.mjs build');
  console.log('  build  Rebuild issues/README.md and board.html from issues/*.md on main; commits only when changed.');
}

async function main() {
  const command = process.argv[2] ?? 'build';
  if (command === '--help' || command === '-h' || command === 'help') {
    usage();
    return;
  }
  if (command !== 'build') {
    usage();
    process.exitCode = 2;
    return;
  }
  // Resolve via import.meta so invoking from a symlink still finds the repository root.
  const repoRoot = process.cwd();
  const workflow = createWorkflow({ repoRoot: path.resolve(repoRoot) });
  const result = workflow.rebuild();
  if (result.changed) console.log('Rebuilt board.html and issues/README.md, then committed to main.');
  else console.log('Board snapshot is already up to date.');
}

main().catch((error) => {
  if (error instanceof WorkflowError) console.error(`${error.code}: ${error.message}`);
  else console.error(error.message);
  process.exitCode = 1;
});
