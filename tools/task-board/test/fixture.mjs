import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const issuesDir = path.resolve(here, '../../../issues');

export function sourceIssue(id, includeBlockers = null) {
  const filename = fs.readdirSync(issuesDir).find((name) => name.startsWith(`${id}-`));
  if (!filename) throw new Error(`source fixture ${id} not found`);
  let text = fs.readFileSync(path.join(issuesDir, filename), 'utf8');
  text = text
    .replace(/^status: .*$/gm, 'status: open')
    .replace(/^(?:started_at|completed_at):.*\r?\n/gm, '')
    .replace(/^- \[[xX]\] /gm, '- [ ] ');
  if (includeBlockers) {
    text = text.replace(/^blocked_by: \[([^\]]*)\]$/gm, (_match, inside) => {
      const kept = inside
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .filter((part) => includeBlockers.includes(part.padStart(4, '0')))
        .map((part) => String(Number(part)));
      return `blocked_by: [${kept.join(', ')}]`;
    });
  }
  return { filename, text };
}

export function writeFixture(target, ids) {
  fs.mkdirSync(target, { recursive: true });
  for (const id of ids) {
    const fixture = sourceIssue(id, ids);
    fs.writeFileSync(path.join(target, fixture.filename), fixture.text, 'utf8');
  }
}
