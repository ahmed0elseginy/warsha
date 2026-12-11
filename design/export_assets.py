#!/usr/bin/env python3
"""Exports the Warsha logo and app icons from the drawing code in brand.html.

Writes SVG masters and PNG/ICO sizes to ./assets. The drawings come from the mark() and
appIcon() functions in brand.html, so the page and the files cannot drift apart.
Needs: node, google-chrome (to rasterise), Pillow.   Run:  python3 export_assets.py
"""
import json, pathlib, subprocess, tempfile
from PIL import Image
here = pathlib.Path(__file__).parent
out = here / 'assets'; out.mkdir(exist_ok=True)
src = (here / 'brand.html').read_text()
js = src[src.index('<script>') + 8: src.index('/* ---------- isometric kit')]
# name -> JS expression that returns an <svg> string
SPEC = {
  'mark': "mark(512,{shadow:true})",
  'mark-flat': "mark(512,{})",
  'mark-on-dark': "mark(512,{shadow:true,shadowColor:'#000',line:'#FAF6EA'})",
  'mark-ink': "mark(512,{head:'none',line:'#1A1320',screen:'#1A1320',eye:'#FAF6EA'})",
  'mark-cream': "mark(512,{head:'none',line:'#FAF6EA',screen:'#FAF6EA',eye:'#1A1320'})",
  'mark-small': "mark(512,{simple:true,line:null})",
  'icon-macos': "appIcon(1024,'mac')",
  'icon-ios': "appIcon(1024,'ios').replace('rx=\"22\"','rx=\"0\"')",
  'icon-windows': "appIcon(1024,'win')",
  'icon-android-round': "appIcon(1024,'round')",
  'icon-maskable': "appIcon(1024,'ios',{plain:true}).replace('rx=\"22\"','rx=\"0\"')",
  'icon-mono-dark': "appIcon(1024,'ios',{bg:'#1A1320',screen:'#2B2433',eye:'#FAF6EA',plain:true})",
}
node = js + "\nconst S=" + json.dumps(SPEC) + ";const o={};for(const k in S)o[k]=eval(S[k]).replace('<svg ','<svg xmlns=\"http://www.w3.org/2000/svg\" ').replace(/ class=\"[^\"]*\"/g,'').replace(' aria-hidden=\"true\"','');console.log(JSON.stringify(o));"
svgs = json.loads(subprocess.run(['node', '-e', node], capture_output=True, text=True, check=True).stdout)
for name, svg in svgs.items():
    (out / f'{name}.svg').write_text(svg + '\n')

def raster(name, size=1024):
    """Render one SVG to a transparent PNG with headless Chrome."""
    with tempfile.TemporaryDirectory() as t:
        page = pathlib.Path(t) / 'p.html'; png = pathlib.Path(t) / 'p.png'
        body = svgs[name].replace('width="512" height="512"', f'width="{size}" height="{size}"').replace('width="1024" height="1024"', f'width="{size}" height="{size}"')
        page.write_text(f'<html><body style="margin:0;background:transparent">{body}</body></html>')
        subprocess.run(['google-chrome', '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000', f'--window-size={size},{size}', f'--screenshot={png}', page.as_uri()], capture_output=True, timeout=120)
        return Image.open(png).convert('RGBA').copy()

def sizes(name, prefix, ns):
    big = raster(name)
    for n in ns:
        big.resize((n, n), Image.LANCZOS).save(out / f'{prefix}-{n}.png')
    return big

sizes('icon-macos', 'icon-macos', [1024, 512, 256, 128, 64])
sizes('icon-windows', 'icon-windows', [256, 48])
sizes('icon-ios', 'icon-ios', [1024, 180])
sizes('icon-android-round', 'icon-android-round', [512, 192])
sizes('icon-maskable', 'icon-maskable', [512, 192])
sizes('mark', 'mark', [512, 256, 128, 64])
small = sizes('mark-small', 'favicon', [48, 32, 16])
(out / 'favicon.svg').write_text(svgs['mark-small'] + '\n')
(out / 'apple-touch-icon.png').write_bytes((out / 'icon-ios-180.png').read_bytes())
small.resize((48, 48), Image.LANCZOS).save(out / 'favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)])
win = raster('icon-windows')
win.resize((256, 256), Image.LANCZOS).save(out / 'icon-windows.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (256, 256)])
print(len(list(out.iterdir())), 'files in', out)
