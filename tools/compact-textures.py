"""Build optional runtime GLBs from originals with lossless embedded WebP (Pillow)."""
import gzip
import json
import struct
from io import BytesIO
from pathlib import Path
from PIL import Image

def chunk(kind, data, pad=b'\0'):
    data += pad * (-len(data) % 4)
    return struct.pack('<I4s', len(data), kind) + data

def compact(path):
    raw = path.read_bytes()
    size = struct.unpack_from('<I', raw, 12)[0]
    model = json.loads(raw[20:20+size])
    binary = raw[28+size:]
    views = model['bufferViews']
    def read(view):
        offset = view.get('byteOffset', 0)
        return binary[offset:offset+view['byteLength']]
    blocks = list(map(read, views))
    for i, image in enumerate(model['images']):
        idx = image['bufferView']
        if image['mimeType'] != 'image/png' or len(blocks[idx]) < 200000:
            continue
        original = Image.open(BytesIO(blocks[idx]))
        assert original.mode == 'RGB' and not original.info.keys() - {'dpi'}
        buf = BytesIO()
        original.save(buf, format='WEBP', lossless=True, exact=True)
        decoded = Image.open(buf)
        assert original.size == decoded.size and original.tobytes() == decoded.tobytes()
        assert len(buf.getvalue()) < len(blocks[idx])
        blocks[idx] = buf.getvalue()
        image['mimeType'] = 'image/webp'
        for texture in model['textures']:
            if texture.get('source') == i:
                texture.setdefault('extensions', {})['EXT_texture_webp'] = {'source': texture.pop('source')}
    for field in ('extensionsUsed', 'extensionsRequired'):
        model.setdefault(field, []).append('EXT_texture_webp')
    payload = bytearray()
    for view, block in zip(views, blocks):
        payload.extend(b'\0' * (-len(payload) % 4))
        view.update(byteOffset=len(payload), byteLength=len(block))
        payload.extend(block)
    model['buffers'][0]['byteLength'] = len(payload)
    body = chunk(b'JSON', json.dumps(model, separators=(',', ':')).encode(), b' ') + chunk(b'BIN\0', bytes(payload))
    return gzip.compress(struct.pack('<4sII', b'glTF', 2, 12+len(body)) + body, mtime=0)

if __name__ == '__main__':
    for name in ['torch','udjat','pillar','brazier-snake','scorpion','snakes']:
        path, = Path('art/3d').rglob(name + '.glb')
        packed = compact(path)
        print(path, len(packed))
        path.with_suffix('.glb.compact').write_bytes(packed)
