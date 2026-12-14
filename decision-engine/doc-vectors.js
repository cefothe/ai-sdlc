// Document vectors — the embedding of every indexed section, kept in a text file that
// belongs in the repository. One line per section, keyed by a hash of the section's
// content, so an unchanged section is never embedded twice, by anyone, on any machine;
// a changed or new section adds a line. Sorted by hash, one record per line: diffs show
// exactly the sections that changed and branches merge without conflicts.
//
//   .ai-sdlc/index/vectors/<model>-<dtype>.jsonl
//     {"model":"Xenova/bge-small-en-v1.5","revision":"…","dtype":"q8","dim":384,"quant":"int8"}
//     {"h":"<sha1 of title+heading+text>","v":"<base64 int8 vector>"}
//
// The model and revision are pinned in the header: a file written by another model or
// revision is ignored (and re-embedded), never mixed.

const { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

const MODEL = {
  id: 'Xenova/bge-small-en-v1.5',
  revision: 'ea104dacec62c0de699686887e3f920caeb4f3e3',
  dtype: 'q8',
  dim: 384,
  // bge retrieval models expect this instruction on the QUERY side only.
  queryPrefix: 'Represent this sentence for searching relevant passages: ',
};

const slug = (model) => `${model.id.replace(/^.*\//, '')}-${model.dtype}`;

function vectorsPath(root, model = MODEL) {
  return join(root, '.ai-sdlc', 'index', 'vectors', `${slug(model)}.jsonl`);
}

const headerOf = (model) => ({ model: model.id, revision: model.revision, dtype: model.dtype, dim: model.dim, quant: 'int8' });
const sameHeader = (a, b) => a && b && ['model', 'revision', 'dtype', 'dim', 'quant'].every((k) => a[k] === b[k]);

// L2-normalised float vector -> int8 (components are in [-1, 1]).
function quantize(vec) {
  const out = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(vec[i] * 127)));
  return out;
}

const encode = (q) => Buffer.from(q.buffer, q.byteOffset, q.byteLength).toString('base64');
const decode = (b64) => {
  const buf = Buffer.from(b64, 'base64');
  return new Int8Array(buf.buffer, buf.byteOffset, buf.byteLength);
};

// Dot product of two int8 vectors as a cosine (vectors were unit length before quantizing).
function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s / (127 * 127);
}

// { map: Map(hash -> Int8Array), compatible } — an absent, unreadable or foreign-model file is an empty map.
function readVectors(file, model = MODEL) {
  const map = new Map();
  if (!existsSync(file)) return { map, compatible: true };
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  let header;
  try { header = JSON.parse(lines[0]); } catch { return { map, compatible: false }; }
  if (!sameHeader(header, headerOf(model))) return { map, compatible: false };
  for (const line of lines.slice(1)) {
    try {
      const r = JSON.parse(line);
      const v = decode(r.v);
      if (typeof r.h === 'string' && v.length === model.dim) map.set(r.h, v);
    } catch {
      /* a damaged line is dropped; its section is re-embedded */
    }
  }
  return { map, compatible: true };
}

// Write the whole file atomically (tmp + rename), sorted by hash.
function writeVectors(file, map, model = MODEL) {
  mkdirSync(dirname(file), { recursive: true });
  const lines = [JSON.stringify(headerOf(model))];
  for (const h of [...map.keys()].sort()) lines.push(JSON.stringify({ h, v: encode(map.get(h)) }));
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${lines.join('\n')}\n`);
  renameSync(tmp, file);
}

module.exports = { MODEL, vectorsPath, readVectors, writeVectors, quantize, cosine, headerOf };
