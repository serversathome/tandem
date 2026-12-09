// A folder as one .zip, written straight to the browser while it is read.
//
// Nothing is held in memory or on disk: each file is fetched from TrueNAS, squeezed
// and passed on. Sizes are not known for sure until a file has been read, so every
// file entry carries its sizes after its data (a "data descriptor"), and files or
// archives past 4 GB use the zip64 fields. Ordinary unzip tools read both.
import zlib from 'node:zlib';
import { once } from 'node:events';

const MAX_ENTRIES = 50000;
const BIG = 0xffffffff;

// Everything under `root`, folders first within each level. Symbolic links and the
// hidden snapshot folder are left out, so the archive cannot loop or balloon.
export async function walk(list, root) {
  const out = [];
  let bytes = 0;
  const todo = [{ dir: root, rel: '' }];
  while (todo.length) {
    const { dir, rel } = todo.pop();
    const items = (await list(dir)).filter((e) => !e.is_ctldir).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of items) {
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.type === 'DIRECTORY') {
        out.push({ dir: true, name, mtime: e.mtime });
        todo.push({ dir: `${dir}/${e.name}`, rel: name });
      } else if (e.type === 'FILE') {
        out.push({ dir: false, name, path: `${dir}/${e.name}`, size: Number(e.size) || 0, mtime: e.mtime });
        bytes += Number(e.size) || 0;
      }
      if (out.length > MAX_ENTRIES) throw new Error(`That folder holds more than ${MAX_ENTRIES.toLocaleString('en-US')} files and folders, which is too many to download as one zip. Download a smaller folder, or copy it with a share.`);
    }
  }
  return { entries: out, bytes };
}

const dosTime = (t) => {
  const d = t ? new Date(t < 1e11 ? t * 1000 : t) : new Date();
  const y = Math.max(1980, d.getFullYear());
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
};
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

// Write the archive to `out`. `top` is the folder name everything sits under inside the zip.
// open(path) gives a readable stream of one file.
export async function writeZip({ entries, top, open, out }) {
  let offset = 0;
  const put = async (buf) => {
    if (out.destroyed || out.writableEnded) throw new Error('The download was cancelled.');
    offset += buf.length;
    if (!out.write(buf)) await once(out, 'drain');
  };
  const central = [];
  const all = [{ dir: true, name: '' }, ...entries];
  for (const e of all) {
    const name = Buffer.from(`${top}${e.name ? `/${e.name}` : ''}${e.dir ? '/' : ''}`, 'utf8');
    const { time, date } = dosTime(e.mtime);
    const at = offset;
    const z64 = !e.dir && e.size >= 0xf0000000;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(z64 ? 45 : 20, 4);
    head.writeUInt16LE(e.dir ? 0x0800 : 0x0808, 6); // names are UTF-8; files give their sizes afterwards
    head.writeUInt16LE(e.dir ? 0 : 8, 8);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    if (z64) { head.writeUInt32LE(BIG, 18); head.writeUInt32LE(BIG, 22); }
    head.writeUInt16LE(name.length, 26);
    const extra = z64 ? Buffer.concat([Buffer.from([1, 0, 16, 0]), Buffer.alloc(16)]) : Buffer.alloc(0);
    head.writeUInt16LE(extra.length, 28);
    await put(Buffer.concat([head, name, extra]));
    let crc = 0;
    let size = 0;
    let packed = 0;
    if (!e.dir) {
      const src = await open(e.path);
      const squeeze = zlib.createDeflateRaw({ level: 1 });
      src.on('data', (c) => { crc = zlib.crc32(c, crc); size += c.length; });
      src.on('error', (err) => squeeze.destroy(err));
      src.pipe(squeeze);
      for await (const c of squeeze) { packed += c.length; await put(c); }
      if (!z64 && (size > BIG || packed > BIG)) throw new Error(`${e.name} grew past 4 GB while it was being read.`);
      const desc = Buffer.alloc(8);
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(crc >>> 0, 4);
      if (z64) await put(Buffer.concat([desc, u64(packed), u64(size)]));
      else { const s = Buffer.alloc(8); s.writeUInt32LE(packed, 0); s.writeUInt32LE(size, 4); await put(Buffer.concat([desc, s])); }
    }
    central.push({ name, dir: e.dir, time, date, crc: crc >>> 0, size, packed, at });
  }
  // The index at the end, which is what unzip tools actually read.
  const cdAt = offset;
  for (const c of central) {
    const x = [];
    if (c.size >= BIG) x.push(u64(c.size));
    if (c.packed >= BIG) x.push(u64(c.packed));
    if (c.at >= BIG) x.push(u64(c.at));
    const xdata = Buffer.concat(x);
    const extra = x.length ? Buffer.concat([Buffer.from([1, 0, xdata.length, 0]), xdata]) : Buffer.alloc(0);
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE((3 << 8) | 45, 4); // made on Unix
    h.writeUInt16LE(x.length ? 45 : 20, 6);
    h.writeUInt16LE(c.dir ? 0x0800 : 0x0808, 8);
    h.writeUInt16LE(c.dir ? 0 : 8, 10);
    h.writeUInt16LE(c.time, 12);
    h.writeUInt16LE(c.date, 14);
    h.writeUInt32LE(c.crc, 16);
    h.writeUInt32LE(Math.min(c.packed, BIG), 20);
    h.writeUInt32LE(Math.min(c.size, BIG), 24);
    h.writeUInt16LE(c.name.length, 28);
    h.writeUInt16LE(extra.length, 30);
    h.writeUInt32LE(((c.dir ? 0o40755 : 0o100644) * 65536 + (c.dir ? 0x10 : 0)) >>> 0, 38);
    h.writeUInt32LE(Math.min(c.at, BIG), 42);
    await put(Buffer.concat([h, c.name, extra]));
  }
  const cdSize = offset - cdAt;
  const n = central.length;
  if (n >= 0xffff || cdAt >= BIG || cdSize >= BIG) {
    const r = Buffer.alloc(56);
    r.writeUInt32LE(0x06064b50, 0);
    r.writeBigUInt64LE(44n, 4);
    r.writeUInt16LE(45, 12);
    r.writeUInt16LE(45, 14);
    r.writeBigUInt64LE(BigInt(n), 24);
    r.writeBigUInt64LE(BigInt(n), 32);
    r.writeBigUInt64LE(BigInt(cdSize), 40);
    r.writeBigUInt64LE(BigInt(cdAt), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(BigInt(offset), 8);
    loc.writeUInt32LE(1, 16);
    await put(Buffer.concat([r, loc]));
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(n, 0xffff), 8);
  end.writeUInt16LE(Math.min(n, 0xffff), 10);
  end.writeUInt32LE(Math.min(cdSize, BIG), 12);
  end.writeUInt32LE(Math.min(cdAt, BIG), 16);
  await put(end);
  return { files: central.filter((c) => !c.dir).length, bytes: central.reduce((a, c) => a + c.size, 0) };
}
