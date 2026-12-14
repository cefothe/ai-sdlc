const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { MODEL, vectorsPath, readVectors, writeVectors, quantize, cosine, headerOf } = require(path.join(ROOT, 'decision-engine', 'doc-vectors.js'));

const unit = (dim, hot) => { const v = new Float32Array(dim); hot.forEach((i) => { v[i] = 1 / Math.sqrt(hot.length); }); return v; };
const model = { ...MODEL, id: 'fake/test-model', dim: 8 };

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vectors-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('quantize / cosine', () => {
  test('a unit vector survives int8 quantisation: self-similarity ~1, orthogonal ~0', () => {
    const a = quantize(unit(8, [0, 1]));
    expect(cosine(a, a)).toBeGreaterThan(0.97);
    expect(cosine(a, quantize(unit(8, [4, 5])))).toBe(0);
  });

  test('values are clamped to the int8 range', () => {
    expect(Array.from(quantize(Float32Array.from([2, -2, 0.5])))).toEqual([127, -127, 64]);
  });
});

describe('vectors file', () => {
  const file = () => path.join(dir, 'v', 'm.jsonl');

  test('round-trips, sorted by hash, one record per line after a header naming the pinned model', () => {
    const map = new Map([['bbb', quantize(unit(8, [1]))], ['aaa', quantize(unit(8, [0]))]]);
    writeVectors(file(), map, model);
    const lines = fs.readFileSync(file(), 'utf8').trim().split('\n');
    expect(JSON.parse(lines[0])).toEqual(headerOf(model));
    expect(lines.slice(1).map((l) => JSON.parse(l).h)).toEqual(['aaa', 'bbb']);
    const back = readVectors(file(), model);
    expect(back.compatible).toBe(true);
    expect(Array.from(back.map.get('aaa'))).toEqual(Array.from(map.get('aaa')));
  });

  test('a missing file is an empty, compatible map', () => {
    expect(readVectors(file(), model)).toMatchObject({ compatible: true, map: new Map() });
  });

  test('a file written by another model or revision is ignored, never mixed', () => {
    writeVectors(file(), new Map([['aaa', quantize(unit(8, [0]))]]), model);
    const other = { ...model, revision: 'different' };
    const r = readVectors(file(), other);
    expect(r.compatible).toBe(false);
    expect(r.map.size).toBe(0);
  });

  test('a damaged line or a wrong-size vector is dropped, the rest kept', () => {
    writeVectors(file(), new Map([['aaa', quantize(unit(8, [0]))]]), model);
    fs.appendFileSync(file(), 'not json\n{"h":"short","v":"AAAA"}\n');
    expect([...readVectors(file(), model).map.keys()]).toEqual(['aaa']);
  });

  test('the default location is the committed vectors directory, named by model and dtype', () => {
    expect(vectorsPath('/repo')).toBe('/repo/.ai-sdlc/index/vectors/bge-small-en-v1.5-q8.jsonl');
  });

  test('writing leaves no temp file behind', () => {
    writeVectors(file(), new Map([['aaa', quantize(unit(8, [0]))]]), model);
    expect(fs.readdirSync(path.dirname(file()))).toEqual(['m.jsonl']);
  });
});
