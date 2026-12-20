import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Tokenizer } from '@huggingface/tokenizers';

export const semanticModelName = 'kekeappa/kor-static-embedding-64';
export const semanticModelRevision = 'cd83eb6b52aa4ea0401cbff7c51c6e21d20e3d6c';
export const semanticMatchThreshold = 0.42;
export const semanticVectorDimensions = 64;
export const semanticVectorFormat = 1;
const dimensions = semanticVectorDimensions;
const vocabularySize = 32_000;
const weightBytes = vocabularySize * dimensions * Float32Array.BYTES_PER_ELEMENT;
const defaultAssets = fileURLToPath(new URL('../../../assets/semantic-search/', import.meta.url));
export const semanticDocumentLimit = 512;
const maxScoredDocuments = semanticDocumentLimit;
const maxDocumentLength = 12_000;
const chunkLength = 700;
const maxChunks = 4;

function checkedFile(directory, filename, size, hash) {
  const path = resolve(directory, filename);
  if (statSync(path).size !== size) throw new Error('Unexpected semantic model asset size');
  const bytes = readFileSync(path);
  if (bytes.byteLength !== size || createHash('sha256').update(bytes).digest('hex') !== hash) {
    throw new Error('Semantic model checksum mismatch');
  }
  return bytes;
}

function loadModel(directory) {
  // These are the same pinned Apache-2.0 assets shipped with the web and Android clients.
  // Validate both files before instantiating the tokenizer; the backend never downloads assets.
  const bytes = checkedFile(directory, 'kor-static-embedding-64.safetensors', 8_192_096,
    '610690daedd7fb81bd2446e6ebaba191f2f0519b74334f62aa649cd69ef13fc4');
  const config = checkedFile(directory, 'korean-tokenizer.json', 751_999,
    'cc02cedb56df2e4d3bb6b5478cef6aa0daa98930c96b46976c8acdd2432459a8');
  const headerLength = Number(bytes.readBigUInt64LE(0));
  const start = 8 + headerLength;
  if (headerLength < 1 || headerLength > 4096 || start % 4 || start + weightBytes !== bytes.byteLength) {
    throw new Error('Invalid semantic model header');
  }
  const tensor = JSON.parse(bytes.subarray(8, start).toString('utf8'))?.['embedding.weight'];
  if (tensor?.dtype !== 'F32' || tensor.shape?.[0] !== vocabularySize || tensor.shape?.[1] !== dimensions ||
    tensor.data_offsets?.[0] !== 0 || tensor.data_offsets?.[1] !== weightBytes) {
    throw new Error('Unsupported semantic model tensor');
  }
  const weights = new Float32Array(bytes.buffer, bytes.byteOffset + start, weightBytes / Float32Array.BYTES_PER_ELEMENT);
  const tokenizer = new Tokenizer(JSON.parse(config.toString('utf8')), {});
  const special = new Set([...tokenizer.get_added_tokens_decoder()].filter(([, token]) => token.special).map(([id]) => id));
  // Mean pooling plus L2 normalization, as in the client embedding implementation.
  return text => {
    const result = new Float32Array(dimensions);
    const input = text.trim();
    if (!input) return result;
    for (const id of tokenizer.encode(input, { add_special_tokens: false }).ids) {
      if (!Number.isInteger(id) || id < 0 || id >= vocabularySize || special.has(id)) continue;
      for (let index = 0; index < dimensions; index++) result[index] += weights[id * dimensions + index];
    }
    const norm = Math.hypot(...result);
    if (norm > 0) for (let index = 0; index < dimensions; index++) result[index] /= norm;
    return result;
  };
}

export function semanticCosine(left, right) {
  let sum = 0;
  for (let index = 0; index < dimensions; index++) sum += left[index] * right[index];
  return Math.max(-1, Math.min(1, sum));
}

export function semanticDocumentWindows(text) {
  // For longer records compare a bounded set of windows across the record. The
  // best window is also the quote supplied as retrieval evidence, rather than
  // attributing a match to a different part of the record.
  const value = typeof text === 'string' ? text.trim().replace(/\s+/gu, ' ').slice(0, maxDocumentLength) : '';
  if (value.length <= chunkLength) return [value];
  const last = value.length - chunkLength;
  const offsets = [...new Set(Array.from({ length: maxChunks }, (_, index) => Math.round(index * last / (maxChunks - 1))))];
  return offsets.map(offset => {
    // Do not split a UTF-16 surrogate pair at either edge.
    const start = offset > 0 && /[\udc00-\udfff]/u.test(value[offset]) ? offset + 1 : offset;
    const excerpt = value.slice(start, start + chunkLength).replace(/[\ud800-\udbff]$/u, '').trim();
    return excerpt;
  });
}

/** Load only the static embedding weights, on the first request. The caller
 * supplies records that have already passed its database permission check.
 * Query/document embeddings and text are scoped to a single retrieval; no
 * shared private-text index is kept or transferred to another service. */
export function createSemanticKnowledge({ assetDirectory = defaultAssets, onError } = {}) {
  let encode;
  let failedAt = -Infinity;
  function getEncoder() {
    if (encode) return encode;
    if (Date.now() - failedAt < 60_000) return null;
    try {
      encode = loadModel(assetDirectory);
      return encode;
    } catch (error) {
      failedAt = Date.now();
      onError?.(error);
      return null;
    }
  }

  function embedQuery(question) {
    if (typeof question !== 'string' || !question.trim() || question.length > 500) return null;
    const model = getEncoder();
    if (!model) return null;
    const query = model(question);
    return query.some(value => value !== 0) ? query : null;
  }

  function embedDocument(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const model = getEncoder();
    return model ? semanticDocumentWindows(text).map(model) : null;
  }

  function forQuery(question) {
    const query = embedQuery(question);
    if (!query) return null;
    let remaining = maxScoredDocuments;
    function match(text) {
      if (remaining <= 0 || typeof text !== 'string' || !text.trim()) return { similarity: 0, excerpt: '' };
      remaining--;
      let best = { similarity: -Infinity, excerpt: '' };
      const excerpts = semanticDocumentWindows(text);
      const vectors = embedDocument(text);
      if (!vectors) return { similarity: 0, excerpt: '' };
      for (const [index, excerpt] of excerpts.entries()) {
        const score = semanticCosine(query, vectors[index]);
        if (score > best.similarity) best = { similarity: score, excerpt };
      }
      return best;
    }
    return { match, similarity: text => match(text).similarity };
  }

  return { forQuery, embedQuery, embedDocument, format: semanticVectorFormat, get available() { return Boolean(getEncoder()); }, name: semanticModelName, revision: semanticModelRevision, dimensions };
}
