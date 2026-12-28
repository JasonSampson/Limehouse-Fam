// Just enough .xlsx reading for the new business tracker: cell values by sheet.
// An .xlsx is a zip of XML files; Node's zlib handles the compression, so no
// spreadsheet library is needed. Formulas are ignored (only their last saved
// value is seen), and no XML entities beyond the standard five are expanded.
import { inflateRawSync } from "node:zlib";

export type Cell = string | number;
export type SheetRows = Map<number, Record<string, Cell>>; // row number -> column letters -> value

const MAX_PART_BYTES = 20 * 1024 * 1024; // guards against a zip bomb

function unzip(file: Buffer): Map<string, () => string> {
  // End of central directory record sits within the last 64 KB.
  let end = -1;
  for (let i = file.length - 22; i >= Math.max(0, file.length - 65_558); i--) {
    if (file.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("This isn't an Excel (.xlsx) file.");

  const parts = new Map<string, () => string>();
  let at = file.readUInt32LE(end + 16);
  for (let n = file.readUInt16LE(end + 10); n > 0; n--) {
    if (file.readUInt32LE(at) !== 0x02014b50) throw new Error("This Excel file is damaged.");
    const method = file.readUInt16LE(at + 10);
    const size = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const local = file.readUInt32LE(at + 42);
    const name = file.toString("utf8", at + 46, at + 46 + nameLength);
    parts.set(name, () => {
      const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
      const data = file.subarray(start, start + size);
      return (method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_PART_BYTES }) : data).toString("utf8");
    });
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return parts;
}

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&amp;": "&" };
const decode = (text: string) => text.replace(/&(lt|gt|quot|apos|amp);/g, (m) => ENTITIES[m]);
const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const textRuns = (xml: string) => decode([...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));

export function readWorkbook(file: Buffer): Map<string, SheetRows> {
  const parts = unzip(file);
  const part = (name: string) => {
    const read = parts.get(name);
    if (!read) throw new Error("This Excel file is missing a part it needs.");
    return read();
  };

  const shared = parts.has("xl/sharedStrings.xml")
    ? [...part("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textRuns(m[1]))
    : [];
  const targets = new Map(
    [...part("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\s[^>]*>/g)].map((m) => [
      attribute(m[0], "Id"),
      attribute(m[0], "Target") ?? "",
    ])
  );

  const sheets = new Map<string, SheetRows>();
  for (const [tag] of part("xl/workbook.xml").matchAll(/<sheet\s[^>]*>/g)) {
    const target = targets.get(attribute(tag, "r:id")) ?? "";
    const xml = part(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    const rows: SheetRows = new Map();
    for (const [, attrs, body] of xml.matchAll(/<c(\s[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      if (body === undefined) continue;
      const ref = /^([A-Z]+)(\d+)$/.exec(attribute(attrs, "r") ?? "");
      if (!ref) continue;
      const type = attribute(attrs, "t");
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: Cell | undefined;
      if (type === "inlineStr") value = textRuns(body);
      else if (raw === undefined) continue;
      else if (type === "s") value = shared[Number(raw)];
      else if (type === "str" || type === "e" || type === "b") value = decode(raw);
      else value = Number(raw);
      if (value === undefined || value === "") continue;
      const row = Number(ref[2]);
      rows.set(row, { ...rows.get(row), [ref[1]]: value });
    }
    sheets.set(decode(attribute(tag, "name") ?? ""), rows);
  }
  return sheets;
}
