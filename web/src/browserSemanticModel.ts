import { Tokenizer } from '@huggingface/tokenizers';

const dimensions = 64;
const vocabularySize = 32_000;
const headerPrefixBytes = 8;
const expectedWeightBytes = vocabularySize * dimensions * Float32Array.BYTES_PER_ELEMENT;
const modelUrl = new URL('../../assets/semantic-search/kor-static-embedding-64.safetensors', import.meta.url);
const tokenizerUrl = new URL('../../assets/semantic-search/korean-tokenizer.json', import.meta.url);

export interface BrowserSemanticModel {
  /** A unit-length sentence embedding, or a zero vector if the tokenizer found no known words. */
  encode(text: string): Float32Array;
}

function readWeights(bytes: ArrayBuffer): Float32Array {
  if (bytes.byteLength < headerPrefixBytes || bytes.byteLength > expectedWeightBytes + 4096) throw new Error('Unexpected Korean embedding size');
  const headerLength = Number(new DataView(bytes).getBigUint64(0, true));
  const weightsStart = headerPrefixBytes + headerLength;
  if (headerLength < 1 || weightsStart % Float32Array.BYTES_PER_ELEMENT || weightsStart + expectedWeightBytes !== bytes.byteLength) {
    throw new Error('Invalid Korean embedding header');
  }
  const header = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, headerPrefixBytes, headerLength));
  const tensor = JSON.parse(header)?.['embedding.weight'];
  if (tensor?.dtype !== 'F32' || tensor.shape?.[0] !== vocabularySize || tensor.shape?.[1] !== dimensions ||
    tensor.data_offsets?.[0] !== 0 || tensor.data_offsets?.[1] !== expectedWeightBytes) {
    throw new Error('Unsupported Korean embedding tensor');
  }
  return new Float32Array(bytes, weightsStart, vocabularySize * dimensions);
}

async function loadAsset(url: URL): Promise<Response> {
  const response = await fetch(url, { cache: 'force-cache', redirect: 'error' });
  if (!response.ok) throw new Error('The Korean search model could not be loaded');
  return response;
}

async function createModel(): Promise<BrowserSemanticModel> {
  const [modelResponse, tokenizerResponse] = await Promise.all([loadAsset(modelUrl), loadAsset(tokenizerUrl)]);
  const [bytes, tokenizerData] = await Promise.all([modelResponse.arrayBuffer(), tokenizerResponse.json()]);
  const weights = readWeights(bytes);
  const tokenizer = new Tokenizer(tokenizerData, {});
  const specialIds = new Set([...tokenizer.get_added_tokens_decoder()].filter(([, token]) => token.special).map(([id]) => id));

  return {
    encode(text) {
      const result = new Float32Array(dimensions);
      const input = text.trim().slice(0, 6000);
      if (!input) return result;
      const { ids } = tokenizer.encode(input, { add_special_tokens: false });
      // The exported StaticEmbedding model averages WordPiece vectors. With L2 normalization,
      // summing first yields the same direction; unknown and control tokens carry no search evidence.
      for (const id of ids) {
        if (!Number.isInteger(id) || id < 0 || id >= vocabularySize || specialIds.has(id)) continue;
        const offset = id * dimensions;
        for (let index = 0; index < dimensions; index++) result[index] += weights[offset + index];
      }
      const norm = Math.hypot(...result);
      if (norm > 0) for (let index = 0; index < dimensions; index++) result[index] /= norm;
      return result;
    },
  };
}

let model: Promise<BrowserSemanticModel> | undefined;

/** Load the pinned, same-origin model once. User text stays inside the browser. */
export function loadBrowserSemanticModel(): Promise<BrowserSemanticModel> {
  model ??= createModel().catch(error => {
    model = undefined;
    throw error;
  });
  return model;
}
