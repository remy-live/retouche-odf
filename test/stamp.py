"""Donne un nouveau numéro de version au site : à lancer avant chaque publication.
Les pages comparent leur numéro à version.txt et se rafraîchissent d'elles-mêmes si elles sont périmées."""
import re, time, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
v = str(int(time.time()))
for name in ['index.html', 'office.html']:
    p = root / name
    h = p.read_text()
    h = re.sub(r'\?v=\d+', '?v=' + v, h)
    h = re.sub(r"RETOUCHE_VERSION = '\d*'", "RETOUCHE_VERSION = '" + v + "'", h)
    p.write_text(h)
(root / 'version.txt').write_text(v + '\n')
print(v)
