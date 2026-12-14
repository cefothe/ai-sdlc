// Local embedder — runs the pinned embedding model on this machine (ONNX via
// transformers.js). Nothing is sent anywhere. The runtime is large (hundreds of MB of
// onnxruntime binaries), so it is NOT an ai-sdlc dependency: it is installed once, on
// demand, into a user-level directory shared by every repo, and loaded from there.
//
//   node decision-engine/doc-embed.js install     install the runtime + download the model
//   AI_SDLC_EMBEDDER_DIR=<dir>                    use another location
//
// Without it everything still works: search falls back to keyword ranking.

const { existsSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { MODEL } = require('./doc-vectors');

const RUNTIME_PACKAGE = '@huggingface/transformers@4.3.2';
const BATCH = 16;

function embedderDir() {
  return process.env.AI_SDLC_EMBEDDER_DIR || join(homedir(), '.cache', 'ai-sdlc', 'embedder');
}

function embedderInstalled(dir = embedderDir()) {
  return existsSync(join(dir, 'node_modules', '@huggingface', 'transformers', 'package.json'));
}

// Install the runtime into `dir` with npm (no shell). Returns { ok, message }.
function installEmbedder({ dir = embedderDir(), run = spawnSync } = {}) {
  const r = run('npm', ['install', '--prefix', dir, RUNTIME_PACKAGE, '--no-audit', '--no-fund'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return { ok: false, message: `npm install failed: ${(r.error && r.error.message) || r.stderr || `exit ${r.status}`}` };
  return { ok: true, message: `installed ${RUNTIME_PACKAGE} in ${dir}` };
}

// Load the model; resolves { model, embedDocs, embedQueries, close } or throws when the runtime is not installed.
async function createEmbedder({ dir = embedderDir(), model = MODEL } = {}) {
  if (!embedderInstalled(dir)) throw new Error(`embedder runtime not installed in ${dir} — run: node decision-engine/doc-embed.js install`);
  const { pipeline, env } = createRequire(join(dir, 'noop.js'))('@huggingface/transformers');
  env.cacheDir = join(dir, 'models');
  const extractor = await pipeline('feature-extraction', model.id, { dtype: model.dtype, revision: model.revision });

  const embed = async (texts) => {
    const out = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const t = await extractor(texts.slice(i, i + BATCH), { pooling: 'mean', normalize: true });
      const dim = t.dims[1];
      if (dim !== model.dim) throw new Error(`model returned ${dim} dimensions, expected ${model.dim}`);
      for (let r = 0; r < t.dims[0]; r++) out.push(Float32Array.from(t.data.subarray(r * dim, (r + 1) * dim)));
    }
    return out;
  };

  return {
    model,
    embedDocs: (texts) => embed(texts),
    embedQueries: (texts) => embed(texts.map((t) => `${model.queryPrefix}${t}`)),
    close: async () => { if (extractor && typeof extractor.dispose === 'function') await extractor.dispose(); },
  };
}

module.exports = { embedderDir, embedderInstalled, installEmbedder, createEmbedder, RUNTIME_PACKAGE };

if (require.main === module) {
  if (process.argv[2] === 'install') {
    const r = installEmbedder();
    console.log(r.message);
    if (!r.ok) process.exit(1);
    createEmbedder().then((e) => e.embedDocs(['warm up']).then(() => e.close())).then(() => console.log(`model ${MODEL.id}@${MODEL.revision.slice(0, 8)} ready`)).catch((err) => {
      console.error(`model download failed: ${err.message}`);
      process.exit(1);
    });
  } else {
    console.error('usage: doc-embed install');
    process.exit(1);
  }
}
