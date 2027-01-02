// node bench/stockpilot/plant.ts <folder with a copy of StockPilot>
import fs from 'node:fs';
import path from 'node:path';
import { BUGS, plant } from './bugs.ts';

const root = process.argv[2];
if (!root || !fs.existsSync(path.join(root, 'src', 'state', 'cart.ts'))) throw new Error('Give the folder of a copy of StockPilot. Its files are changed, so do not give your own working folder.');
for (const [file, text] of plant((f) => fs.readFileSync(path.join(root, f), 'utf8'))) fs.writeFileSync(path.join(root, file), text);
console.log(`${BUGS.length} faults are in ${root}`);
