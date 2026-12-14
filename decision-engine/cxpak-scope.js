// cxpak scope — which part of the repo a task is about, so the structural overview
// handed to the implementer is about THAT, not the whole repository.
//
// `cxpak overview --tokens 6k` on a large repo ranks files by global importance and
// is identical for every task: on premia_v3 (25M tokens, 5,862 files) it listed 13
// files, none under internal/trading, 12 in matcher/ scripts/ docs/. With
// `--workspace <dir>` the same budget is spent inside the directory (12 of 12
// relevant, and 13 s instead of 37 s). The scope comes from the task's own code
// references, snapped to the architecture overview's component code paths.

const { existsSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { loadOverviews } = require('./architecture-context');

const MAX_SCOPES = 3;
const SAFE_PATH_RE = /^[\w.-]+(?:\/[\w.-]+)*$/;
const norm = (p) => String(p).replace(/^\.\//, '').replace(/\/+$/, '');

// Directories the architecture overview assigns to components (endpoints and files excluded).
function componentDirs(root) {
  try {
    return [...new Set(loadOverviews(root, []).flatMap((o) => o.components.flatMap((c) => c.paths)).map(norm)
      .filter((p) => SAFE_PATH_RE.test(p) && !/\.[A-Za-z0-9]+$/.test(p)))];
  } catch {
    return [];
  }
}

// Up to `max` workspace directories for the task, most-referenced first: [{ name, path }].
function scopesForTask(root, task, { max = MAX_SCOPES } = {}) {
  const fm = (task && task.frontmatter) || {};
  const refs = [...(fm.references || []), ...(fm.refs || [])]
    .filter((r) => typeof r === 'string' && r.includes('/') && !/^(https?:|docs\/)/.test(r) && !r.includes('..'))
    .map(norm);
  if (!refs.length) return [];
  const dirs = componentDirs(root);
  const counts = new Map();
  for (const ref of refs) {
    const owner = dirs.filter((d) => ref === d || ref.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0];
    const scope = owner || dirname(ref);
    // The process's own files (.ai-sdlc decisions, config) are not code: an overview of them says nothing about the change.
    if (!SAFE_PATH_RE.test(scope) || scope === '.' || scope.startsWith('.ai-sdlc') || !existsSync(join(root, scope))) continue;
    counts.set(scope, (counts.get(scope) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([path]) => ({ name: path, path }));
}

module.exports = { scopesForTask, componentDirs, MAX_SCOPES };
