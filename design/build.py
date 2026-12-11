#!/usr/bin/env python3
"""Builds index.html: one page with tabs that holds every design page.

Each source page (factory, screens, design-system, brand, proposal) is embedded with system.css
inlined and shown in a frame, so the set works as a single file with no links to follow.
Run it after editing any source page:  python3 build.py
"""
import json, pathlib
here = pathlib.Path(__file__).parent
css = (here / 'system.css').read_text()
PAGES = [('screens', 'Screens'), ('factory', 'Factory simulation'), ('design-system', 'Design system'), ('brand', 'Identity'), ('proposal', 'Proposal')]
GO = """<script>document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(!a)return;var m=(a.getAttribute('href')||'').match(/^(factory|screens|design-system|brand|proposal|index)\\.html$/);if(m){e.preventDefault();parent.postMessage({warshaGo:m[1]==='index'?'proposal':m[1]},'*');}});</script>"""
blobs = []
for name, _ in PAGES:
    html = (here / f'{name}.html').read_text()
    html = html.replace('<link rel="stylesheet" href="system.css">', '<style>\n' + css + '\n</style>')
    html = html.replace('</body>', GO + '</body>')
    blobs.append(f'<script type="application/json" id="p-{name}">' + json.dumps(html).replace('</', '<\\/') + '</script>')
tabs = ''.join(f'<button class="tab" role="tab" data-p="{n}">{t}</button>' for n, t in PAGES)
out = f'''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Warsha design proposal</title>
<meta name="claude:search" content="Warsha is a web app for running teams of coding agents, shown as a living isometric factory where each project is a factory, each agent is a robot at a station and each task is a crate on a production line. This page holds the approved design system, a working factory simulation with up to 50 agents, mock-ups of every screen at desktop and phone width, and the original proposal.">
<link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20width%3D%22512%22%20height%3D%22512%22%20viewBox%3D%220%200%2020%2020%22%3E%3Crect%20x%3D%223%22%20y%3D%224%22%20width%3D%2213%22%20height%3D%2213%22%20rx%3D%222.6%22%20fill%3D%22%23E9B43C%22%20/%3E%3Crect%20x%3D%224.5%22%20y%3D%227%22%20width%3D%2210%22%20height%3D%227%22%20rx%3D%221%22%20fill%3D%22%231A1320%22/%3E%3Crect%20x%3D%226%22%20y%3D%229%22%20width%3D%222.5%22%20height%3D%223%22%20fill%3D%22%23FFE7A0%22/%3E%3Crect%20x%3D%2210.5%22%20y%3D%229%22%20width%3D%222.5%22%20height%3D%223%22%20fill%3D%22%23FFE7A0%22/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=Pixelify+Sans:wght@600&display=swap" rel="stylesheet">
<style>
{css}
/* Layout: a slim bar of tabs, and the chosen page fills the rest of the viewport. */
html,body{{height:100%;overflow:hidden}}
body{{display:grid;grid-template-rows:auto minmax(0,1fr)}}
.hub{{display:flex;align-items:center;gap:12px;padding:6px 12px;border-bottom:1px solid var(--line-strong);background:var(--panel);min-width:0}}
.hub .name{{display:flex;align-items:center;gap:8px;font:600 15px/20px "Pixelify Sans",var(--f-mono);white-space:nowrap}}
.hub .name i{{width:20px;height:20px;border-radius:4px;background:var(--accent);border:1.5px solid var(--text);display:grid;place-items:center}}
.hub .name i::after{{content:"";width:12px;height:8px;border-radius:2px;background:linear-gradient(90deg,transparent 18%,#FFE7A0 18% 40%,transparent 40% 60%,#FFE7A0 60% 82%,transparent 82%) center/100% 46% no-repeat,#1A1320}}
iframe{{border:0;width:100%;height:100%;display:block;background:var(--bg)}}
@media(max-width:600px){{.hub .name span{{display:none}}}}
</style>
</head>
<body>
<header class="hub"><span class="name"><i></i><span>Warsha</span></span><div class="tabs" role="tablist" aria-label="Design pages">{tabs}</div></header>
<iframe id="view" title="Design page"></iframe>
{chr(10).join(blobs)}
<script>
const view=document.getElementById('view'),tabs=[...document.querySelectorAll('.tab')];
function show(p){{const el=document.getElementById('p-'+p);if(!el)return;view.srcdoc=JSON.parse(el.textContent);tabs.forEach(t=>t.setAttribute('aria-selected',t.dataset.p===p));}}
tabs.forEach(t=>t.onclick=()=>show(t.dataset.p));
addEventListener('message',e=>{{if(e.data&&e.data.warshaGo)show(e.data.warshaGo);}});
show((location.hash||'').slice(1)||'screens');
</script>
</body>
</html>
'''
(here / 'index.html').write_text(out)
print('index.html', len(out) // 1024, 'KB')
