"""Check geometry and animation bytes and decoded pixels against original GLBs."""
import gzip
from io import BytesIO
import json
from pathlib import Path
import struct
from PIL import Image

def parse(b):
    magic, version, length, size = struct.unpack_from('<4sIII', b)
    assert (magic,version,length) == (b'glTF',2,len(b))
    g = json.loads(b[20:20+size])
    data = b[28+size:]
    views = []
    for view in g['bufferViews']:
        start = view.pop('byteOffset',0)
        views.append(data[start:start+view.pop('byteLength')])
    del g['buffers'][0]['byteLength']
    return g,views

files = list(Path('art/3d').rglob('*.glb.compact'))
assert {path.name for path in files} == {
    name + '.glb.compact' for name in ('torch', 'udjat', 'pillar', 'brazier-snake')
}
for path in files:
    original, src = parse(path.with_suffix('').read_bytes())
    model, dst = parse(gzip.decompress(path.read_bytes()))
    for key in ('extensionsRequired','extensionsUsed'):
        model[key].remove('EXT_texture_webp')
        if not model[key] and key not in original: del model[key]
    for texture in model['textures']:
        if 'EXT_texture_webp' in texture.get('extensions',{}):
            texture['source'] = texture['extensions'].pop('EXT_texture_webp')['source']
            if not texture['extensions']: del texture['extensions']
    for image in model['images']:
        if image['mimeType']!='image/webp': continue
        image['mimeType']='image/png'
        i=image['bufferView']
        a,b=[Image.open(BytesIO(buffers[i])).convert('RGBA') for buffers in (src,dst)]
        assert a.size==b.size and a.tobytes()==b.tobytes()
        dst[i]=src[i]
    assert src==dst and model==original, path
    print('PASS',path)
