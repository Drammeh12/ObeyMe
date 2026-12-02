// Reads documents in the browser, so ObeyMe can check every word before anything is sent.
// Word (.docx), Excel (.xlsx), PowerPoint (.pptx), PDF with text, and plain text files become text.
// Pictures are made smaller and stay pictures; ObeyMe treats them by the organisation's rule for
// what it cannot read. Nothing here sends anything anywhere.
(function () {
  "use strict";
  const TEXT = /\.(txt|md|csv|tsv|json|log|xml|html?|yaml|yml)$/i;
  const MAX_CHARS = 150000;

  async function inflate(bytes, format) {
    const ds = new DecompressionStream(format);
    const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
  }

  // ---- zip (the inside of .docx, .xlsx and .pptx) ----
  async function unzip(buf) {
    const b = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("not a zip");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
      files[name] = { method, csize, local };
      p += 46 + nameLen + extraLen + commentLen;
    }
    return {
      names: Object.keys(files),
      async text(name) {
        const f = files[name];
        if (!f) return null;
        const lp = f.local, start = lp + 30 + dv.getUint16(lp + 26, true) + dv.getUint16(lp + 28, true);
        const raw = b.subarray(start, start + f.csize);
        const data = f.method === 0 ? raw : await inflate(raw, "deflate-raw");
        return new TextDecoder().decode(data);
      },
    };
  }
  const xml = (s) => new DOMParser().parseFromString(s, "application/xml");
  const byNum = (a, b) => Number((a.match(/(\d+)\.xml$/) || [0, 0])[1]) - Number((b.match(/(\d+)\.xml$/) || [0, 0])[1]);

  async function docx(buf) {
    const z = await unzip(buf);
    const d = xml(await z.text("word/document.xml"));
    const paras = [...d.getElementsByTagNameNS("*", "p")].map((p) => [...p.getElementsByTagNameNS("*", "t")].map((t) => t.textContent).join(""));
    return paras.filter((x) => x.trim()).join("\n");
  }
  async function xlsx(buf) {
    const z = await unzip(buf);
    const shared = [];
    const ss = await z.text("xl/sharedStrings.xml");
    if (ss) for (const si of xml(ss).getElementsByTagNameNS("*", "si")) shared.push([...si.getElementsByTagNameNS("*", "t")].map((t) => t.textContent).join(""));
    const wb = await z.text("xl/workbook.xml");
    const sheetNames = wb ? [...xml(wb).getElementsByTagNameNS("*", "sheet")].map((s) => s.getAttribute("name")) : [];
    const out = [];
    const sheets = z.names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort(byNum);
    for (let i = 0; i < sheets.length; i++) {
      out.push(`Sheet: ${sheetNames[i] || i + 1}`);
      for (const row of xml(await z.text(sheets[i])).getElementsByTagNameNS("*", "row")) {
        const cells = [...row.getElementsByTagNameNS("*", "c")].map((c) => {
          const v = c.getElementsByTagNameNS("*", "v")[0], is = c.getElementsByTagNameNS("*", "t")[0];
          if (c.getAttribute("t") === "s" && v) return shared[Number(v.textContent)] ?? "";
          return (v || is)?.textContent ?? "";
        });
        if (cells.some((x) => x !== "")) out.push(cells.join(", "));
      }
    }
    return out.join("\n");
  }
  async function pptx(buf) {
    const z = await unzip(buf);
    const slides = z.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNum);
    const out = [];
    for (let i = 0; i < slides.length; i++) {
      const d = xml(await z.text(slides[i]));
      out.push(`Slide ${i + 1}: ` + [...d.getElementsByTagNameNS("*", "p")].map((p) => [...p.getElementsByTagNameNS("*", "t")].map((t) => t.textContent).join("")).filter((x) => x.trim()).join(" / "));
    }
    return out.join("\n");
  }

  // ---- PDF: the text inside it (a scan has none, and is then treated as a picture) ----
  function a85(str) { // ASCII85, used by ReportLab and others
    const s = str.replace(/\s/g, "").replace(/^<~/, "").replace(/~>.*$/, "");
    const out = []; let group = [];
    for (const ch of s) {
      if (ch === "z" && !group.length) { out.push(0, 0, 0, 0); continue; }
      const v = ch.charCodeAt(0) - 33; if (v < 0 || v > 84) continue;
      group.push(v);
      if (group.length === 5) { let n = 0; for (const g of group) n = n * 85 + g; out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255); group = []; }
    }
    if (group.length) { const k = group.length; while (group.length < 5) group.push(84); let n = 0; for (const g of group) n = n * 85 + g; const b = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; out.push(...b.slice(0, k - 1)); }
    return Uint8Array.from(out);
  }
  const latin1 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
  function literal(s, i) { // s[i] === "(" ; returns [bytes, next index]
    const out = []; let depth = 1; i++;
    while (i < s.length && depth) {
      let c = s[i];
      if (c === "\\") {
        const n = s[i + 1];
        const esc = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 }[n];
        if (esc !== undefined) { out.push(esc); i += 2; continue; }
        if (/[0-7]/.test(n)) { let o = ""; let k = i + 1; while (k < i + 4 && /[0-7]/.test(s[k])) o += s[k++]; out.push(parseInt(o, 8) & 255); i = k; continue; }
        if (n === "\r" || n === "\n") { i += n === "\r" && s[i + 2] === "\n" ? 3 : 2; continue; }
        i += 2; continue;
      }
      if (c === "(") depth++;
      if (c === ")" && --depth === 0) { i++; break; }
      out.push(c.charCodeAt(0) & 255); i++;
    }
    return [out, i];
  }
  function cmaps(streams) {
    const map = new Map();
    const hex = (h) => parseInt(h, 16);
    const uni = (h) => { let s = ""; for (let k = 0; k + 4 <= h.length; k += 4) s += String.fromCharCode(hex(h.slice(k, k + 4))); return s; };
    for (const st of streams) {
      if (!st.includes("begincmap")) continue;
      for (const blk of st.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(hex(m[1]), uni(m[2]));
      for (const blk of st.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
          const a = hex(m[1]), z = hex(m[2]);
          if (m[4]) { const base = hex(m[4]); for (let c = a; c <= z && c - a < 5000; c++) map.set(c, String.fromCharCode(base + c - a)); }
          else { const list = [...m[5].matchAll(/<([0-9a-fA-F]+)>/g)]; list.forEach((x, k) => map.set(a + k, uni(x[1]))); }
        }
      }
    }
    return map;
  }
  async function pdf(buf) {
    const raw = latin1(new Uint8Array(buf));
    const streams = [];
    const re = /stream\r?\n/g;
    let m;
    while ((m = re.exec(raw))) {
      const start = m.index + m[0].length;
      const end = raw.indexOf("endstream", start);
      if (end < 0) break;
      const dict = raw.slice(Math.max(0, m.index - 400), m.index);
      const body = raw.slice(start, end).replace(/\r?\n$/, "");
      const bytes = Uint8Array.from(body, (c) => c.charCodeAt(0));
      const dictOwn = dict.slice(dict.lastIndexOf("<<"));
      if (/\/(Image|DCTDecode|JPXDecode|CCITTFax)/.test(dictOwn)) { re.lastIndex = end + 9; continue; }
      let data = bytes;
      if (/\/ASCII85Decode|\/A85\b/.test(dictOwn)) data = a85(body);
      if (/\/FlateDecode|\/Fl\b/.test(dictOwn)) { try { data = await inflate(data, "deflate"); } catch { re.lastIndex = end + 9; continue; } }
      streams.push(latin1(data));
      re.lastIndex = end + 9; // past "endstream", so the word is not taken for the start of another stream
    }
    const map = cmaps(streams);
    const two = map.size && [...map.keys()].some((k) => k > 255);
    const decode = (bytes) => {
      if (map.size) {
        let s = "";
        if (two && bytes.length % 2 === 0) { for (let i = 0; i < bytes.length; i += 2) s += map.get((bytes[i] << 8) | bytes[i + 1]) ?? ""; return s; }
        for (const b of bytes) s += map.get(b) ?? String.fromCharCode(b);
        return s;
      }
      return String.fromCharCode(...bytes);
    };
    const lines = [];
    for (const s of streams) {
      if (!/\bBT\b/.test(s) || !/T[Jj*'"]/.test(s)) continue;
      let line = "", i = 0;
      const flush = () => { if (line.trim()) lines.push(line.replace(/\s+/g, " ").trim()); line = ""; };
      while (i < s.length) {
        const c = s[i];
        if (c === "(") { const [b, n] = literal(s, i); line += decode(b); i = n; continue; }
        if (c === "<" && s[i + 1] !== "<") {
          const e = s.indexOf(">", i); const h = s.slice(i + 1, e).replace(/\s/g, "");
          const b = []; for (let k = 0; k + 1 < h.length; k += 2) b.push(parseInt(h.slice(k, k + 2), 16));
          line += decode(b); i = e + 1; continue;
        }
        if (c === "]" ) { i++; continue; }
        // a large negative kerning number inside TJ means a space
        if (c === "-" && /\d/.test(s[i + 1])) { const mm = /^-\d+(\.\d+)?/.exec(s.slice(i, i + 12)); if (mm && Number(mm[0]) < -180 && !line.endsWith(" ")) line += " "; i += mm ? mm[0].length : 1; continue; }
        const op = /^(T\*|Td|TD|Tm|ET|'|")/.exec(s.slice(i, i + 2));
        if (op && /\s/.test(s[i - 1] || " ")) {
          if (op[1] === "ET" || op[1] === "T*" || op[1] === "'" || op[1] === '"') flush();
          else if (op[1] === "Td" || op[1] === "TD" || op[1] === "Tm") {
            const before = s.slice(Math.max(0, i - 40), i).trim().split(/\s+/);
            const y = Number(before[before.length - 1]);
            if (op[1] === "Tm" || (Number.isFinite(y) && Math.abs(y) > 0.5)) flush(); else if (!line.endsWith(" ")) line += " ";
          }
          i += op[1].length; continue;
        }
        i++;
      }
      flush();
    }
    return lines.join("\n");
  }

  // ---- pictures: made smaller, kept as pictures ----
  function picture(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 1600, k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL("image/jpeg", 0.85));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That picture could not be opened.")); };
      img.src = url;
    });
  }

  // A readable result: { kind: "text", text, note } or { kind: "image", dataUrl, note }.
  async function readFile(file) {
    if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} is larger than 20 MB.`);
    const name = file.name.toLowerCase();
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.type) || /\.(png|jpe?g|webp|gif)$/.test(name)) return { kind: "image", dataUrl: await picture(file), note: "Picture" };
    let text;
    if (TEXT.test(name) || file.type.startsWith("text/")) text = await file.text();
    else if (name.endsWith(".docx")) text = await docx(await file.arrayBuffer());
    else if (name.endsWith(".xlsx")) text = await xlsx(await file.arrayBuffer());
    else if (name.endsWith(".pptx")) text = await pptx(await file.arrayBuffer());
    else if (name.endsWith(".pdf")) {
      text = await pdf(await file.arrayBuffer());
      const letters = (text.match(/[A-Za-z]/g) || []).length;
      if (letters < 20) throw new Error(`${file.name} looks like a scan, so it has no text ObeyMe can check. Take a photo of the page instead, or attach a PDF with text.`);
    } else throw new Error(`ObeyMe cannot read ${file.name} yet. Attach a PDF, Word, Excel, PowerPoint or text file, or a picture.`);
    text = text.replace(/\u0000/g, "").trim();
    if (!text) throw new Error(`${file.name} has no text in it.`);
    const cut = text.length > MAX_CHARS;
    return { kind: "text", text: cut ? text.slice(0, MAX_CHARS) : text, note: `${text.length.toLocaleString()} characters${cut ? ", the first part only" : ""}` };
  }

  window.OMRead = { readFile, _pdf: pdf, _docx: docx, _xlsx: xlsx };
})();
