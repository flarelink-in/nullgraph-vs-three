/** The benchmark on a page of its own. Everything it runs is in `duel/`; `README.md` lists what the address may hold. */

import './page.css';

import { parseFlags } from './core/flags.ts';
import { mountFrameDuel } from './duel/controller.ts';
import { DUEL_DEFAULT_COUNT } from './duel/workload.ts';

const flags = parseFlags(location.search);
const light = flags.chamber === null ? matchMedia('(prefers-color-scheme: light)').matches : flags.chamber === 'light';
document.documentElement.style.colorScheme = light ? 'light' : 'dark';

await mountFrameDuel({
    initialEngine: flags.renderer ?? 'nullgraph',
    initialCount: flags.entities ?? DUEL_DEFAULT_COUNT,
    initialChamber: light ? 'light' : 'dark',
    calm: flags.calm,
    timed: flags.timed,
});
