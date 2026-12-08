import fs from 'node:fs';
const [file, ...rest] = process.argv.slice(2);
const B = { w: -81.0, e: -75.4, s: 22.9, n: 27.7 };
const gj = JSON.parse(fs.readFileSync(file, 'utf8'));
let out = [];
for (const f of gj.features) {
  const g = f.geometry; if (!g) continue;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : g.type === 'LineString' ? [[g.coordinates]] : g.type === 'MultiLineString' ? g.coordinates.map(c => [c]) : [];
  for (const p of polys) {
    const ring = p[0];
    let n = 0, minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    for (const [x, y] of ring) { if (x >= B.w && x <= B.e && y >= B.s && y <= B.n) n++; minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
    if (n) out.push({ n, total: ring.length, holes: p.length - 1, bbox: [minx, miny, maxx, maxy].map(v => +v.toFixed(3)), props: JSON.stringify(f.properties).slice(0, 80) });
  }
}
out.sort((a, b) => b.n - a.n);
console.log(out.length, 'polys; vertices inside', out.reduce((s, o) => s + o.n, 0));
for (const o of out.slice(0, 40)) console.log(o.n, o.total, o.holes, o.bbox.join(','), o.props);
