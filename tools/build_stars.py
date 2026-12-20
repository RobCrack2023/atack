"""Genera public/tex/stars.bin a partir del catálogo HYG v4.1 (astronexus/HYG-Database, CC BY-SA 4.0).

Uso:  python tools/build_stars.py ruta/hygdata_v41.csv [mag_max]

Formato (little-endian): uint32 N, luego N registros de 6 bytes:
  uint16 ra  (0..65535 -> 0..2*pi, J2000)
  int16  dec (-32767..32767 -> -pi/2..pi/2)
  uint8  mag ((mag + 2) * 20, mag en -2..10.7)
  uint8  ci  ((B-V + 0.5) * 100, B-V en -0.5..2.0)
"""
import csv, struct, sys, math

src = sys.argv[1]
mag_max = float(sys.argv[2]) if len(sys.argv) > 2 else 7.0
out = []
with open(src, newline='', encoding='utf-8') as f:
    for row in csv.DictReader(f):
        if row['proper'] == 'Sol':
            continue
        try:
            mag = float(row['mag']); ra = float(row['rarad']); dec = float(row['decrad'])
        except ValueError:
            continue
        if mag > mag_max:
            continue
        try:
            ci = float(row['ci'])
        except ValueError:
            ci = 0.6   # sin color: tipo solar
        out.append((mag, ra, dec, ci))
out.sort()
buf = bytearray(struct.pack('<I', len(out)))
for mag, ra, dec, ci in out:
    buf += struct.pack('<HhBB',
        int(round((ra % (2 * math.pi)) / (2 * math.pi) * 65535)) & 0xFFFF,
        int(round(dec / (math.pi / 2) * 32767)),
        max(0, min(255, int(round((mag + 2) * 20)))),
        max(0, min(255, int(round((max(-0.5, min(2.0, ci)) + 0.5) * 100)))))
dst = 'public/tex/stars.bin'
open(dst, 'wb').write(buf)
print(len(out), 'estrellas ->', dst, len(buf), 'bytes; mas brillante', out[0][0], 'mas tenue', out[-1][0])
