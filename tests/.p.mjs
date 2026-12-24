
import { tempoVerdict } from '$lib/utils/tempo.ts';
const v = tempoVerdict({ bpmA: 81.7, bpmB: 96.2 });
console.log(JSON.stringify(v, null, 1));
