// dist/cjs holds CommonJS: without this marker, Node reads its .js as ESM ("type": "module").
import { writeFileSync } from "node:fs";

writeFileSync(new URL("../dist/cjs/package.json", import.meta.url), '{ "type": "commonjs" }\n');
