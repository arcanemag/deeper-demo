"""Run from the project root. Originals remain the authoritative fallback."""
import gzip
from pathlib import Path

for name in ('anubis','scorpion','snakes','sarcophagus','Moves','Explorer.web','traveler','chest','horus','uraeus'):
    source, = Path('art/3d').rglob(name+'.glb')
    raw = source.read_bytes()
    compressed = gzip.compress(raw, compresslevel=9, mtime=0)
    assert gzip.decompress(compressed) == raw
    source.with_suffix('.glb.bin').write_bytes(compressed)
    print(name, len(raw), len(compressed))
