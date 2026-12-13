# Korean semantic search model

The unmodified model weights and WordPiece tokenizer are from [kekeappa/kor-static-embedding-64](https://huggingface.co/kekeappa/kor-static-embedding-64/tree/cd83eb6b52aa4ea0401cbff7c51c6e21d20e3d6c) at revision `cd83eb6b52aa4ea0401cbff7c51c6e21d20e3d6c`. The upstream model card declares the Apache License, Version 2.0. See [LICENSE.txt](LICENSE.txt).

| Bundled file | Upstream file | SHA-256 |
| --- | --- | --- |
| `kor-static-embedding-64.safetensors` | `model.safetensors` | `610690daedd7fb81bd2446e6ebaba191f2f0519b74334f62aa649cd69ef13fc4` |
| `korean-tokenizer.json` | `tokenizer.json` | `cc02cedb56df2e4d3bb6b5478cef6aa0daa98930c96b46976c8acdd2432459a8` |

The browser uses the upstream Sentence Transformers static embedding method and an L2-normalized vector for semantic similarity. Model inference uses browser memory, with no inference API or transmission of the text being encoded.
