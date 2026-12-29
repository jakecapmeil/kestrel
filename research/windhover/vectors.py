"""A small table of word vectors, so a word the training messages never used ("forecast", "programme") starts near the ones they did.
  python3 vectors.py <data dir> [--n 16000]     reads <data dir>/potion (minishlab/potion-base-2M, MIT licence), writes <data dir>/intent/vectors.npz
Only whole words of that model are kept, most common first: a word it splits into pieces, a typo or a name has no vector and is read by its letters alone."""
import json, re, sys
import numpy as np
from safetensors.numpy import load_file


if __name__ == '__main__':
    D = sys.argv[1]; n = int(sys.argv[sys.argv.index('--n') + 1]) if '--n' in sys.argv else 16000
    v = json.load(open(f'{D}/potion/tokenizer.json'))['model']['vocab']; E = load_file(f'{D}/potion/model.safetensors')['embeddings'].astype(np.float32)
    E = E - E.mean(0); E /= np.linalg.norm(E, axis=1, keepdims=True).clip(1e-6)
    words = [w for w in sorted(v, key=v.get) if re.fullmatch('[a-z]{2,}', w)][:n]; X = E[[v[w] for w in words]]
    np.savez(f'{D}/intent/vectors.npz', words=np.array(words), x=X.astype(np.float32)); print(X.shape)
    ix = {w: i for i, w in enumerate(words)}
    for w in 'forecast estimate programme mileage jog grateful fastest erase watch private'.split(): print(w, '->', ', '.join(words[i] for i in np.argsort(-X @ X[ix[w]])[1:9]) if w in ix else 'none')
