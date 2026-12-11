// Debug helper: print how a file is parsed and chunked.
//   npm run inspect -- path/to/file.pdf
import fs from "node:fs";
import { parseFile, detectKind } from "../src/ingest/parse.js";
import { chunkBlocks } from "../src/ingest/chunk.js";
const f = process.argv[2];
const data = fs.readFileSync(f);
const p = await parseFile(detectKind(f, data), data);
console.log("pages", p.pageCount, "warnings", p.warnings, "blocks", p.blocks.length);
for (const c of chunkBlocks(p.blocks)) console.log(`--- chunk ${c.ord} p${c.pageStart} h=${c.heading}\n${c.content}`);
